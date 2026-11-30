import { createHash } from 'node:crypto';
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
  },
  splits: ReadonlyArray<{
    amount: number;
    category: string;
    description: string | null;
    className?: string | null;
    customerName?: string | null;
  }>,
): QboLine[] {
  const total = Math.abs(cents(parent.amount));
  // step11 part 3: a split's own class, else its transaction's (step11 part 4: its customer too).
  const withClass = (
    c: string | null | undefined,
    customer?: string | null,
  ) => ({
    ...(c ? { className: c } : {}),
    ...(customer ? { customerName: customer } : {}),
  });
  const parts = splits.map((s) => ({
    category: s.category,
    cents: Math.abs(cents(s.amount)),
    description: s.description,
    ...withClass(
      s.className || parent.className,
      s.customerName || parent.customerName,
    ),
  }));
  const taken = parts.reduce((sum, p) => sum + p.cents, 0);
  const lines: QboLine[] = [];
  if (total - taken > 0) {
    lines.push({
      category: parent.category,
      cents: total - taken,
      description: parent.description,
      ...withClass(parent.className, parent.customerName),
    });
  }
  for (const p of parts) if (p.cents > 0) lines.push(p);
  return lines;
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
  if (type === 'Purchase') {
    if (refId(txn.EntityRef) !== fromId) return null;
    return { ...syncToken, EntityRef: ref };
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
  return changed ? { ...syncToken, Line } : null;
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
      return key;
    }),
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
}

/** step11 part 3: what to leave out of the body (QuickBooks refused it on this file). */
export interface QboBodyOmit {
  classes?: boolean;
  fields?: boolean;
  /** step11 part 4 */
  locations?: boolean;
  customers?: boolean;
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
    `${family.description} · bank feed ${family.externalId}`,
    4000,
  );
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
      ...custom,
      ...department,
      Line: family.lines.map((l) => ({
        DetailType: 'DepositLineDetail',
        Amount: money(l.cents),
        ...(l.description ? { Description: qboText(l.description, 4000) } : {}),
        DepositLineDetail: {
          AccountRef: { value: accountOf(l.category) },
          ...(refs.entity
            ? { Entity: { value: refs.entity.id, type: refs.entity.type } }
            : {}),
          ...classRef(l),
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
    ...custom,
    ...department,
    Line: family.lines.map((l) => ({
      DetailType: 'AccountBasedExpenseLineDetail',
      Amount: money(l.cents),
      ...(l.description ? { Description: qboText(l.description, 4000) } : {}),
      AccountBasedExpenseLineDetail: {
        AccountRef: { value: accountOf(l.category) },
        ...classRef(l),
        ...customerRef(l),
      },
    })),
  };
}
