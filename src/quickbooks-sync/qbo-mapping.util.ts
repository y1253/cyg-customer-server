import { createHash } from 'node:crypto';
import { categoryKey } from '../bookkeeping/category-key.util';
import type { AccountType } from '../bookkeeping/chart-of-accounts';

/**
 * step11 (internal, 2026-11-23) — the pure rules of the QuickBooks push: how one bank-feed
 * transaction (with its splits) becomes ONE QuickBooks Purchase or Deposit, and the hash
 * that says whether what was sent is still what the books say.
 */

/** One line of the QuickBooks transaction: a category and its share, in positive cents. */
export interface QboLine {
  category: string;
  cents: number;
  /** The sub-name or split name shown on the line; null = none. */
  description: string | null;
  /** step11 part 3: the line's QuickBooks class (the book's CLASS column); null = none. */
  className?: string | null;
  /** step11 part 4: the line's QuickBooks customer / project (the CUSTOMER column). */
  customerName?: string | null;
  /**
   * step11 part 6: the line's QuickBooks tax code (the TAXCODE column) — QuickBooks then
   * works the tax out of the amount itself (tax-inclusive).
   */
  taxCode?: string | null;
}

/** step11 part 3: a QuickBooks custom field's value (`ref` = its DefinitionId). */
export interface QboFieldValue {
  ref: string;
  value: string;
}

export interface QboFamily {
  rowId: number;
  externalId: string;
  /** YYYY-MM-DD — posted, else pending. */
  date: string;
  /** The bank amount in cents: + = money in, − = money out. */
  cents: number;
  /** The payee; null = no entity on the QuickBooks side. */
  name: string | null;
  description: string;
  /** step11 part 6: the customer's / staff's own description (null = the bank's). */
  memo?: string | null;
  kind: 'BANK' | 'CREDIT_CARD';
  /** The `PlaidAccount` its statement belongs to (its QuickBooks bank account). */
  plaidAccountId: number;
  lines: QboLine[];
  /** step11 part 3: the transaction's custom field values (the book's FIELD columns). */
  fields?: QboFieldValue[];
  /** step11 part 4: the transaction's QuickBooks location (the LOCATION column). */
  location?: string | null;
  /**
   * step11 part 5: the name / sub-name the payee is (its QuickBooks link is saved on it);
   * null = a "-mix" payee, linked to nothing. Not part of the hash.
   */
  link?: QboPayeeLink | null;
  /**
   * step11 part 6: the same transaction without tax codes, its tax-rule splits as their own
   * lines — sent instead when QuickBooks refuses the tax. Not part of the hash.
   */
  untaxedLines?: QboLine[];
}

/** step11 part 5: which of ours a QuickBooks payee is — a sub-name or a name. */
export type QboPayeeLink = { subNameId: number } | { name: string };

export type QboTxnType = 'Purchase' | 'Deposit';

export const UNCATEGORIZED_EXPENSE = 'Uncategorized Expense';
export const UNCATEGORIZED_INCOME = 'Uncategorized Income';

const cents = (n: number): number => Math.round(n * 100);

/**
 * The family's lines: what the transaction keeps after its splits (in its own category),
 * then each split. Every split's amount is its own share (a split of a split stores what is
 * left of it), so the lines add up to the bank amount. Zero lines are dropped.
 */
export function familyLines(
  parent: {
    amount: number;
    category: string;
    description: string | null;
    className?: string | null;
    customerName?: string | null;
    taxCode?: string | null;
  },
  splits: ReadonlyArray<{
    amount: number;
    category: string;
    description: string | null;
    className?: string | null;
    customerName?: string | null;
    taxCode?: string | null;
  }>,
): QboLine[] {
  const total = Math.abs(cents(parent.amount));
  // step11 part 3: a split's own class, else its transaction's (step11 part 4: its customer
  // too; step11 part 6: its tax code too).
  const withClass = (
    c: string | null | undefined,
    customer?: string | null,
    taxCode?: string | null,
  ) => ({
    ...(c ? { className: c } : {}),
    ...(customer ? { customerName: customer } : {}),
    ...(taxCode ? { taxCode } : {}),
  });
  const parts = splits.map((s) => ({
    category: s.category,
    cents: Math.abs(cents(s.amount)),
    description: s.description,
    ...withClass(
      s.className || parent.className,
      s.customerName || parent.customerName,
      s.taxCode || parent.taxCode,
    ),
  }));
  const taken = parts.reduce((sum, p) => sum + p.cents, 0);
  const lines: QboLine[] = [];
  if (total - taken > 0) {
    lines.push({
      category: parent.category,
      cents: total - taken,
      description: parent.description,
      ...withClass(parent.className, parent.customerName, parent.taxCode),
    });
  }
  for (const p of parts) if (p.cents > 0) lines.push(p);
  return lines;
}

/**
 * step11 part 6 (2026-11-29): QuickBooks works the tax out itself (user's decision), so a
 * split rule's tax cut (a rule with no category of its own — `taxRuleIds`) on a line that has
 * a tax code is folded back into the line it was cut from: into that split when it came from
 * a split, else simply left out (the transaction's own line grows by it). Other splits stay.
 */
export function foldTaxSplits<
  T extends {
    id: number;
    amount: number;
    splitRuleId: number | null;
    ruleSourceId: number | null;
  },
>(
  splits: readonly T[],
  taxRuleIds: ReadonlySet<number>,
  taxedSource: (sourceId: number) => boolean,
): T[] {
  const folded = splits.filter(
    (s) =>
      s.splitRuleId !== null &&
      taxRuleIds.has(s.splitRuleId) &&
      s.ruleSourceId !== null &&
      taxedSource(s.ruleSourceId),
  );
  if (!folded.length) return [...splits];
  const gone = new Set(folded.map((s) => s.id));
  const extra = new Map<number, number>();
  for (const s of folded)
    extra.set(s.ruleSourceId!, (extra.get(s.ruleSourceId!) ?? 0) + s.amount);
  return splits
    .filter((s) => !gone.has(s.id))
    .map((s) =>
      extra.has(s.id)
        ? {
            ...s,
            amount: Math.round((s.amount + (extra.get(s.id) ?? 0)) * 100) / 100,
          }
        : s,
    );
}

/**
 * Money out = a Purchase. Money in = a Deposit into a bank account; on a credit card it is a
 * card credit (a Purchase with `Credit: true` — QuickBooks takes no Deposit into a card).
 */
export function qboTypeOf(
  family: Pick<QboFamily, 'cents' | 'kind'>,
): QboTxnType {
  if (family.cents < 0) return 'Purchase';
  return family.kind === 'CREDIT_CARD' ? 'Purchase' : 'Deposit';
}

/** The account a category posts to: Uncategorized goes to QuickBooks' own uncategorized ones. */
export function qboCategoryName(category: string, moneyOut: boolean): string {
  if (category === 'Uncategorized') {
    return moneyOut ? UNCATEGORIZED_EXPENSE : UNCATEGORIZED_INCOME;
  }
  return qboText(category);
}

/** QuickBooks' AccountType for a category of ours (a new account it does not have yet). */
export function qboAccountType(
  name: string,
  type: AccountType,
): { AccountType: string } {
  if (name === UNCATEGORIZED_EXPENSE) return { AccountType: 'Expense' };
  if (name === UNCATEGORIZED_INCOME) return { AccountType: 'Income' };
  switch (type) {
    case 'INCOME':
      return { AccountType: 'Income' };
    case 'ASSET':
      return { AccountType: 'Other Current Asset' };
    case 'LIABILITY':
      return { AccountType: 'Other Current Liability' };
    case 'EQUITY':
      return { AccountType: 'Equity' };
    case 'EXPENSE':
      return { AccountType: 'Expense' };
  }
}

/**
 * A name QuickBooks accepts: no colon (its sub-account separator), no tabs / new lines,
 * at most 100 characters.
 */
export function qboText(value: string, max = 100): string {
  return value
    .replace(/[:\t\r\n]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** step11.md (2026-11-25): what a payee of several categories is called in QuickBooks. */
export const MIX_SUFFIX = '-mix';

/**
 * The payee as QuickBooks shows it. A name whose transactions sit under sub-names of two or
 * more categories ("Walmart - Office", "Walmart - Meals") has no one category, and QuickBooks
 * has no sub-names for a payee — so it is pushed as "Walmart-mix" (user's decision, step11.md).
 */
export function qboPayeeName(name: string, mixed: boolean): string {
  if (!mixed) return qboText(name);
  return `${qboText(name, 100 - MIX_SUFFIX.length)}${MIX_SUFFIX}`;
}

/**
 * step11 part 5 (2026-11-29): who a transaction is pushed under. A transaction whose lines are
 * in two or more categories is "<name>-mix" (user's rule: one payee cannot carry several
 * categories there); otherwise its sub-name ("Walmart - Office", its own vendor / customer in
 * QuickBooks), else its name. null = no payee.
 */
export function qboPayeeOf(
  name: string | null,
  subName: string | null,
  lines: readonly Pick<QboLine, 'category'>[],
): string | null {
  if (!name?.trim()) return null;
  if (new Set(lines.map((l) => l.category)).size > 1) {
    return qboPayeeName(name, true) || null;
  }
  return qboText(subName?.trim() || name) || null;
}

/**
 * step11 part 6 (2026-11-29): which sub-names are their OWN QuickBooks payee — only while
 * their parent has two or more ordinary ones (`splitKey` '') holding rows of their own (not
 * only a split rule's cuts). A name with one sub-name, or empty ones a split import made,
 * is pushed under the name itself (user: "one category + one vendor").
 */
export function ownPayeeSubNames(
  subs: ReadonlyArray<{
    id: number;
    nameId: number;
    splitKey: string;
    /** Its rows that are not a split rule's cut. */
    rows: number;
  }>,
): Set<number> {
  const byParent = new Map<number, number[]>();
  for (const s of subs) {
    if (s.splitKey || s.rows <= 0) continue;
    const list = byParent.get(s.nameId) ?? [];
    list.push(s.id);
    byParent.set(s.nameId, list);
  }
  const own = new Set<number>();
  for (const ids of byParent.values())
    if (ids.length >= 2) for (const id of ids) own.add(id);
  return own;
}

/** step11 part 6: a QuickBooks account as read (active ones only). */
export interface QboAccountRow {
  id: string;
  name: string;
  /** "Parent:Child" for a sub-account. */
  fqn: string;
  type: string;
}

const EXACT_ONLY_TYPES = new Set([
  'Bank',
  'Credit Card',
  'Accounts Receivable',
  'Accounts Payable',
]);
const EXPENSE_TYPES = new Set([
  'Expense',
  'Other Expense',
  'Cost of Goods Sold',
]);
const INCOME_TYPES = new Set(['Income', 'Other Income']);

/**
 * step11 part 6 (2026-11-29): the QuickBooks account a category posts to, out of the file's
 * accounts — its exact Name (any case), else its full "Parent:Child" name, else the same
 * account spelled another way (`categoryKey`: "Office Expense" = "Office expenses"). Bank,
 * card, receivable and payable accounts count only on an exact name. Several fits: one of
 * the money's side (expense out, income in) first, then the oldest (lowest Id). null = make it.
 */
export function pickQboAccount(
  wanted: string,
  accounts: readonly QboAccountRow[],
  moneyOut: boolean,
): QboAccountRow | null {
  const lower = wanted.trim().toLowerCase();
  const spaced = (v: string) =>
    v.replace(/:/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  const key = categoryKey(wanted);
  const tiers: Array<(a: QboAccountRow) => boolean> = [
    (a) => a.name.trim().toLowerCase() === lower,
    (a) => a.fqn.trim().toLowerCase() === lower || spaced(a.fqn) === lower,
    (a) =>
      !!key &&
      !EXACT_ONLY_TYPES.has(a.type) &&
      (categoryKey(a.name) === key || categoryKey(a.fqn) === key),
  ];
  const side = moneyOut ? EXPENSE_TYPES : INCOME_TYPES;
  const rank = (a: QboAccountRow) => (side.has(a.type) ? 0 : 1);
  const idOf = (a: QboAccountRow) => Number(a.id) || Number.MAX_SAFE_INTEGER;
  for (const fits of tiers) {
    const found = accounts.filter(fits);
    if (!found.length) continue;
    return [...found].sort((x, y) => rank(x) - rank(y) || idOf(x) - idOf(y))[0];
  }
  return null;
}

/**
 * step11 part 6: the Names-tab group a QuickBooks payee type IS (a Vendor cannot become a
 * Customer there, so the group is QuickBooks'); an Employee goes to the book's "Employees"
 * group (`employeesKey`).
 */
export function qboGroupOf(
  type: string | null,
  employeesKey: string,
): string | null {
  if (type === 'Vendor') return 'SUPPLIER';
  if (type === 'Customer') return 'CUSTOMER';
  if (type === 'Employee') return employeesKey;
  return null;
}

/** step11 part 6: what a payee not in QuickBooks yet is made as — its group, else the money's side. */
export function qboEntityTypeFor(
  group: string | null | undefined,
  moneyOut: boolean,
): 'Vendor' | 'Customer' {
  if (group === 'SUPPLIER') return 'Vendor';
  if (group === 'CUSTOMER') return 'Customer';
  return moneyOut ? 'Vendor' : 'Customer';
}

/** step11 part 5: one profile field of a name (`LedgerName.fields` / `SubName.fields`). */
export interface QboProfileField {
  kind: string;
  label: string;
  value: string;
}

const isMobile = (label: string): boolean => /mobile|cell/i.test(label);

/**
 * step11 part 5 (2026-11-29): a name's profile as a QuickBooks Vendor / Customer / Employee
 * sparse-update body. Every part is always sent — '' when the name has none — so a value
 * removed here is removed there too. The first phone is PrimaryPhone (one labelled mobile /
 * cell goes to Mobile), the first email, address and website their fields; notes and other
 * fields are joined into Notes. An Employee has no website, notes or billing address.
 */
export function qboProfileBody(
  type: 'Vendor' | 'Customer' | 'Employee',
  fields: readonly QboProfileField[],
): Record<string, unknown> {
  const of = (kind: string) => fields.filter((f) => f.kind === kind);
  const phones = of('PHONE');
  const mobile = phones.find((p) => isMobile(p.label));
  const primary = phones.find((p) => p !== mobile) ?? null;
  const [email, address, website] = ['EMAIL', 'ADDRESS', 'WEBSITE'].map(
    (k) => of(k)[0],
  );
  const used = new Set([primary, mobile, email, address, website]);
  const notes = fields
    .filter((f) => !used.has(f))
    .map((f) => (f.label ? `${f.label}: ${f.value}` : f.value))
    .join('\n');
  const body: Record<string, unknown> = {
    PrimaryPhone: { FreeFormNumber: (primary?.value ?? '').slice(0, 30) },
    Mobile: { FreeFormNumber: (mobile?.value ?? '').slice(0, 30) },
    PrimaryEmailAddr: { Address: (email?.value ?? '').slice(0, 100) },
  };
  if (type === 'Employee') {
    body.PrimaryAddr = { Line1: (address?.value ?? '').slice(0, 500) };
    return body;
  }
  body.BillAddr = { Line1: (address?.value ?? '').slice(0, 500) };
  body.WebAddr = { URI: (website?.value ?? '').slice(0, 1000) };
  body.Notes = notes.slice(0, 2000);
  return body;
}

/** Whether a QuickBooks payee already shows this profile (nothing to send). */
export function qboProfileSame(
  entity: Record<string, unknown>,
  body: Record<string, unknown>,
): boolean {
  const get = (o: unknown, k: string): string => {
    const v = (o as Record<string, unknown> | undefined)?.[k];
    return typeof v === 'string' ? v : '';
  };
  for (const [key, value] of Object.entries(body)) {
    if (typeof value === 'string') {
      if (get(entity, key) !== value) return false;
      continue;
    }
    for (const [k, v] of Object.entries(value as Record<string, string>)) {
      if (get(entity[key], k) !== v) return false;
    }
  }
  return true;
}

/** A QuickBooks payee (Vendor / Customer / Employee) as a reference. */
export interface QboPayeeRef {
  id: string;
  type: string;
}

type RefLike = { value?: unknown } | undefined;
const refId = (ref: unknown): string | null => {
  const v = (ref as RefLike)?.value;
  return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
};

/**
 * step11 part 2 (2026-11-26): a QuickBooks Purchase / Deposit, as read, moved from payee
 * `fromId` to `to` (a name merge). Returns the sparse-update body, or null when the
 * transaction does not name that payee. A Deposit names its payee per LINE, and a sparse
 * update replaces the whole `Line` array, so every line is sent back (only the matching
 * ones changed).
 */
export function repointEntity(
  type: QboTxnType,
  txn: Record<string, unknown>,
  fromId: string,
  to: QboPayeeRef,
): Record<string, unknown> | null {
  const syncToken =
    typeof txn.SyncToken === 'string' ? { SyncToken: txn.SyncToken } : {};
  const ref = { value: to.id, type: to.type };
  // step11 part 6: QuickBooks refuses a sparse Purchase update without PaymentType +
  // AccountRef, a Deposit's without DepositToAccountRef (the 2026-11-27 history-fix refusal).
  const required = (keys: string[]) =>
    Object.fromEntries(
      keys.filter((k) => txn[k] !== undefined).map((k) => [k, txn[k]]),
    );
  if (type === 'Purchase') {
    if (refId(txn.EntityRef) !== fromId) return null;
    return {
      ...syncToken,
      ...required(['PaymentType', 'AccountRef']),
      EntityRef: ref,
    };
  }
  const lines = Array.isArray(txn.Line)
    ? (txn.Line as Array<Record<string, unknown>>)
    : [];
  let changed = false;
  const Line = lines.map((line) => {
    const detail = line.DepositLineDetail as
      | Record<string, unknown>
      | undefined;
    if (!detail || refId(detail.Entity) !== fromId) return line;
    changed = true;
    return { ...line, DepositLineDetail: { ...detail, Entity: ref } };
  });
  return changed
    ? { ...syncToken, ...required(['DepositToAccountRef']), Line }
    : null;
}

/** A string literal in a QuickBooks query (`'Owner\'s Loan'`). */
export function qboQuote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** What was sent, as a hash: a different hash = the transaction is updated in QuickBooks. */
export function familyHash(family: QboFamily): string {
  const key = {
    type: qboTypeOf(family),
    date: family.date,
    cents: family.cents,
    name: family.name,
    account: family.plaidAccountId,
    lines: family.lines.map((l) => {
      // step11 part 3: a class joins the key only when there is one, so books without
      // classes keep their old hashes (nothing re-pushed for them). Same for a customer.
      const key: unknown[] = l.className
        ? [l.category, l.cents, l.description, l.className]
        : [l.category, l.cents, l.description];
      if (l.customerName) key.push({ customer: l.customerName });
      // step11 part 6: likewise a tax code.
      if (l.taxCode) key.push({ tax: l.taxCode });
      return key;
    }),
    ...(family.memo ? { memo: family.memo } : {}),
    ...(family.fields?.length
      ? { fields: family.fields.map((f) => [f.ref, f.value]) }
      : {}),
    ...(family.location ? { location: family.location } : {}),
  };
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

export interface QboRefs {
  bankAccountId: string;
  entity: { id: string; type: 'Vendor' | 'Customer' | 'Employee' } | null;
  /** Category → QuickBooks account id (already resolved, by `qboCategoryName`). */
  accountIds: ReadonlyMap<string, string>;
  /** step11 part 3: class name → QuickBooks Class id (a name missing = no ClassRef). */
  classIds?: ReadonlyMap<string, string>;
  /** step11 part 4: the location's QuickBooks Department id (none = no DepartmentRef). */
  departmentId?: string | null;
  /** step11 part 4: customer name → QuickBooks Customer id (a name missing = no CustomerRef). */
  customerIds?: ReadonlyMap<string, string>;
  /**
   * step11 part 6: tax code name → its id and the rates of this transaction's side (sales
   * for a Deposit, purchase for a Purchase). A code missing = no TaxCodeRef on the line.
   */
  taxCodes?: ReadonlyMap<string, { id: string; rates: readonly number[] }>;
}

/** step11 part 3: what to leave out of the body (QuickBooks refused it on this file). */
export interface QboBodyOmit {
  classes?: boolean;
  fields?: boolean;
  /** step11 part 4 */
  locations?: boolean;
  customers?: boolean;
  /** step11 part 6: send `untaxedLines`, with no tax codes. */
  taxes?: boolean;
}

/**
 * step11 part 6: what a tax-inclusive line of `gross` cents is before its tax — gross ×
 * 100 / (100 + Σ rates), to the cent. QuickBooks works the tax out from there.
 */
export function inclusiveNetCents(
  gross: number,
  rates: readonly number[],
): number {
  const sum = rates.reduce((a, r) => a + r, 0);
  if (!sum) return gross;
  return Math.round((gross * 100) / (100 + sum));
}

const money = (c: number): number => Number((c / 100).toFixed(2));

/** The Purchase / Deposit body (create, or the fields of a sparse update). */
export function qboBody(
  family: QboFamily,
  refs: QboRefs,
  omit: QboBodyOmit = {},
): Record<string, unknown> {
  const moneyOut = family.cents < 0;
  const note = qboText(
    `${family.memo?.trim() || family.description} · bank feed ${family.externalId}`,
    4000,
  );
  // step11 part 6: lines with a tax code QuickBooks has → tax-inclusive, QuickBooks works it out.
  const lines =
    omit.taxes && family.untaxedLines ? family.untaxedLines : family.lines;
  const taxOf = (l: QboLine) =>
    !omit.taxes && l.taxCode ? refs.taxCodes?.get(l.taxCode) : undefined;
  const taxed = lines.some((l) => taxOf(l));
  const amounts = (l: QboLine): Record<string, unknown> => {
    const tax = taxed ? taxOf(l) : undefined;
    if (!tax) return { Amount: money(l.cents) };
    return {
      Amount: money(inclusiveNetCents(l.cents, tax.rates)),
      TaxInclusiveAmt: money(l.cents),
    };
  };
  const taxRef = (l: QboLine, deposit: boolean): Record<string, unknown> => {
    const tax = taxed ? taxOf(l) : undefined;
    if (!tax) return {};
    return {
      TaxCodeRef: { value: tax.id },
      ...(deposit ? { TaxApplicableOn: 'Sales' } : {}),
    };
  };
  const taxHeader = taxed ? { GlobalTaxCalculation: 'TaxInclusive' } : {};
  const accountOf = (category: string): string => {
    const id = refs.accountIds.get(qboCategoryName(category, moneyOut));
    if (!id) throw new Error(`No QuickBooks account for "${category}"`);
    return id;
  };
  const classRef = (l: QboLine): Record<string, unknown> => {
    const id =
      !omit.classes && l.className
        ? refs.classIds?.get(l.className)
        : undefined;
    return id ? { ClassRef: { value: id } } : {};
  };
  const custom =
    !omit.fields && family.fields?.length
      ? {
          CustomField: family.fields.map((f) => ({
            DefinitionId: f.ref,
            Type: 'StringType',
            StringValue: f.value.slice(0, 255),
          })),
        }
      : {};
  // step11 part 4: the transaction's location; a Purchase line's customer / project.
  const department =
    !omit.locations && refs.departmentId
      ? { DepartmentRef: { value: refs.departmentId } }
      : {};
  const customerRef = (l: QboLine): Record<string, unknown> => {
    const id =
      !omit.customers && l.customerName
        ? refs.customerIds?.get(l.customerName)
        : undefined;
    return id ? { CustomerRef: { value: id } } : {};
  };
  if (qboTypeOf(family) === 'Deposit') {
    return {
      DepositToAccountRef: { value: refs.bankAccountId },
      TxnDate: family.date,
      PrivateNote: note,
      ...taxHeader,
      ...custom,
      ...department,
      Line: lines.map((l) => ({
        DetailType: 'DepositLineDetail',
        ...amounts(l),
        ...(l.description ? { Description: qboText(l.description, 4000) } : {}),
        DepositLineDetail: {
          AccountRef: { value: accountOf(l.category) },
          ...(refs.entity
            ? { Entity: { value: refs.entity.id, type: refs.entity.type } }
            : {}),
          ...classRef(l),
          ...taxRef(l, true),
        },
      })),
    };
  }
  return {
    PaymentType: family.kind === 'CREDIT_CARD' ? 'CreditCard' : 'Cash',
    AccountRef: { value: refs.bankAccountId },
    TxnDate: family.date,
    PrivateNote: note,
    ...(!moneyOut ? { Credit: true } : {}),
    ...(refs.entity
      ? { EntityRef: { value: refs.entity.id, type: refs.entity.type } }
      : {}),
    ...taxHeader,
    ...custom,
    ...department,
    Line: lines.map((l) => ({
      DetailType: 'AccountBasedExpenseLineDetail',
      ...amounts(l),
      ...(l.description ? { Description: qboText(l.description, 4000) } : {}),
      AccountBasedExpenseLineDetail: {
        AccountRef: { value: accountOf(l.category) },
        ...classRef(l),
        ...customerRef(l),
        ...taxRef(l, false),
      },
    })),
  };
}
