/**
 * step11 part 8 (2026-11-30): "Sync from QuickBooks" — the pure part. The internal API reads
 * every QuickBooks Purchase / Deposit (since the import's date, or all of them while the push is
 * on) and sends them here; the book then mirrors QuickBooks: a row per transaction, QuickBooks'
 * payee and category on it. User's decisions: QuickBooks wins (where it changed); payees that
 * look like one business ("Agence de mobilite durable montreal", "… montreal - Travel", "Agence
 * De Mobilite Durabl") become sub-names under one name here, each still its own payee there.
 */

export interface PullLine {
  /** QuickBooks' account id (what the push sends back when the row is edited). */
  accountId: string | null;
  /** QuickBooks' account name — our category. */
  category: string;
  categoryType: string | null;
  /** Always positive. */
  cents: number;
  /**
   * step8 (2026-12-03, part 2): the Accounts Receivable / Undeposited Funds account QuickBooks
   * booked this customer money on — `category` is its products' income account instead.
   */
  sourceCategory?: string;
}

export interface PullPayee {
  id: string;
  type: 'Vendor' | 'Customer' | 'Employee';
  name: string;
}

export interface PullTxn {
  qboId: string;
  type: 'Purchase' | 'Deposit';
  /** YYYY-MM-DD */
  date: string;
  /** + = money in, − = money out. */
  cents: number;
  bankAccountId: string | null;
  bankAccountName: string | null;
  bankKind: 'BANK' | 'CREDIT_CARD';
  payee: PullPayee | null;
  lines: PullLine[];
  /** The transaction's own text (a line's description, else its note). */
  memo: string | null;
  /** QuickBooks' `MetaData.LastUpdatedTime` (ISO). */
  updatedAt: string | null;
  /** Lines we cannot rebuild (items) — the push never writes it back. */
  locked: boolean;
}

const PAYEE_TYPES = ['Vendor', 'Customer', 'Employee'];

const str = (v: unknown, max = 191): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

/** What the internal API sent, checked — anything not shaped like a transaction is dropped. */
export function cleanPullTxns(input: unknown): PullTxn[] {
  if (!Array.isArray(input)) return [];
  const out: PullTxn[] = [];
  for (const raw of input as Array<Record<string, unknown>>) {
    if (!raw || typeof raw !== 'object') continue;
    const qboId = str(raw.qboId, 32);
    const date = typeof raw.date === 'string' ? raw.date.slice(0, 10) : '';
    const cents = Math.round(Number(raw.cents));
    if (
      !qboId ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(cents) ||
      !cents
    )
      continue;
    const p = raw.payee as Record<string, unknown> | null | undefined;
    const payee: PullPayee | null =
      p &&
      typeof p === 'object' &&
      str(p.id, 32) &&
      str(p.name, 100) &&
      PAYEE_TYPES.includes(String(p.type))
        ? {
            id: str(p.id, 32)!,
            type: p.type as PullPayee['type'],
            name: str(p.name, 100)!,
          }
        : null;
    const lines = Array.isArray(raw.lines)
      ? (raw.lines as Array<Record<string, unknown>>).flatMap((l) => {
          const category = str(l?.category, 120);
          const c = Math.abs(Math.round(Number(l?.cents)));
          if (!category || !Number.isFinite(c)) return [];
          const source = str(l.sourceCategory, 120);
          return [
            {
              accountId: str(l.accountId, 32),
              category,
              categoryType: str(l.categoryType, 64),
              cents: c,
              ...(source ? { sourceCategory: source } : {}),
            },
          ];
        })
      : [];
    out.push({
      qboId,
      type: raw.type === 'Deposit' ? 'Deposit' : 'Purchase',
      date,
      cents,
      bankAccountId: str(raw.bankAccountId, 32),
      bankAccountName: str(raw.bankAccountName),
      bankKind: raw.bankKind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK',
      payee,
      lines,
      memo: str(raw.memo, 512),
      updatedAt: str(raw.updatedAt, 40),
      locked: raw.locked === true,
    });
  }
  return out;
}

/** "Agence De Mobilité, Durabl" → "agence de mobilite durabl". */
export function lookAlikeKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** How long a shared start must be before two names count as one business. */
export const LOOK_ALIKE_MIN = 12;

/**
 * One business? Same name; one is "<the other> - <anything>"; or one starts with the other and
 * that start is at least `LOOK_ALIKE_MIN` characters ("Agence De Mobilite Durabl" / "Agence de
 * mobilite durable montreal"). A short name only joins by the " - " form ("metro - Travel").
 */
export function sameBusiness(a: string, b: string): boolean {
  const ka = lookAlikeKey(a);
  const kb = lookAlikeKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const dash = (x: string, y: string) => {
    const i = x.indexOf(' - ');
    return i > 0 && lookAlikeKey(x.slice(0, i)) === lookAlikeKey(y);
  };
  if (dash(a, b) || dash(b, a)) return true;
  const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  return short.length >= LOOK_ALIKE_MIN && long.startsWith(short);
}

/** A "<name>-mix" payee our push made for a transaction divided into several categories. */
export function mixBase(name: string): string | null {
  const m = /^(.+?)-mix$/i.exec(name.trim());
  return m ? m[1].trim() : null;
}

/** Groups of names that are one business (union-find over `sameBusiness`), each in input order. */
export function groupLookAlikes(names: readonly string[]): number[][] {
  const parent = names.map((_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++)
      if (sameBusiness(names[i], names[j])) parent[find(j)] = find(i);
  const groups = new Map<number, number[]>();
  names.forEach((_, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), i]);
  });
  return [...groups.values()];
}

const words = (name: string): string[] =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);

/**
 * The name a group of look-alikes sits under: the whole words they all start with, spelled as
 * the most used one spells them ("Agence de mobilite"). A member that IS that start gives its
 * own name; a start shorter than 8 characters gives the most used member's name.
 */
export function parentNameOf(
  members: ReadonlyArray<{ name: string; count: number }>,
): string {
  const top = [...members].sort((a, b) => b.count - a.count)[0];
  if (members.length < 2) return top.name;
  const lists = members.map((m) => words(m.name).map((w) => w.toLowerCase()));
  let n = 0;
  while (lists.every((l) => n < l.length && l[n] === lists[0][n])) n++;
  const exact = members.find((m, i) => lists[i].length === n);
  if (exact) return exact.name;
  // The most used member's own spelling of those words, cut where its n-th word ends.
  const prefix = top.name.normalize('NFD').replace(/[̀-ͯ]/g, '');
  let seen = 0;
  let end = 0;
  for (const m of prefix.matchAll(/[A-Za-z0-9]+/g)) {
    if (seen === n) break;
    seen++;
    end = m.index + m[0].length;
  }
  const start = top.name.slice(0, end).trim();
  return start.length >= 8 ? start : top.name;
}

/** Each payee's categories with how often QuickBooks used them, most used first. */
export function payeeCategories(
  txns: readonly PullTxn[],
): Map<string, { payee: PullPayee; categories: string[]; count: number }> {
  const counts = new Map<
    string,
    { payee: PullPayee; cats: Map<string, number>; count: number }
  >();
  for (const t of txns) {
    if (!t.payee) continue;
    const key = payeeKey(t.payee);
    const entry = counts.get(key) ?? {
      payee: t.payee,
      cats: new Map<string, number>(),
      count: 0,
    };
    entry.count++;
    for (const l of t.lines)
      entry.cats.set(l.category, (entry.cats.get(l.category) ?? 0) + 1);
    counts.set(key, entry);
  }
  const out = new Map<
    string,
    { payee: PullPayee; categories: string[]; count: number }
  >();
  for (const [key, e] of counts)
    out.set(key, {
      payee: e.payee,
      count: e.count,
      categories: [...e.cats.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([c]) => c),
    });
  return out;
}

export const payeeKey = (p: { type: string; id: string }): string =>
  `${p.type}:${p.id}`;

/** Should a linked row take QuickBooks' version? Only when QuickBooks changed it after our sync. */
export function changedInQbo(
  updatedAt: string | null,
  syncedAt: Date | null,
): boolean {
  if (!syncedAt) return true;
  const t = updatedAt ? Date.parse(updatedAt) : NaN;
  // A minute of slack: our own push stamps QuickBooks a moment before we stamp the row.
  return Number.isFinite(t) && t > syncedAt.getTime() + 60_000;
}

/**
 * step8 part 2: a linked row still filed under the A/R account QuickBooks booked its customer
 * money on, while the money's products now give it an income category — it is re-filed once
 * (after that its category is no longer the A/R one), whether or not QuickBooks changed it.
 */
export function receivableRefile(
  t: PullTxn,
  rowCategory: string | null,
  ours: (category: string) => string,
): boolean {
  const first = t.lines[0];
  if (!rowCategory || !first?.sourceCategory) return false;
  const row = rowCategory.trim().toLowerCase();
  return (
    t.lines.some(
      (l) =>
        !!l.sourceCategory &&
        [l.sourceCategory, ours(l.sourceCategory)].some(
          (c) => c.trim().toLowerCase() === row,
        ),
    ) && ours(first.category).trim().toLowerCase() !== row
  );
}

/** First and last day of a transaction's month (YYYY-MM-DD). */
export function monthBounds(date: string): { start: string; end: string } {
  const [y, m] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return {
    start: `${y}-${mm}-01`,
    end: `${y}-${mm}-${String(last).padStart(2, '0')}`,
  };
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export const monthLabel = (date: string): string =>
  `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
