import type { QboPayee } from '../quickbooks-sync/qbo-relink.util';
import type { SubNameView } from './sub-names.service';
import type { NameView, NamesView } from './tax.service';
import { nameMatches, type NamesQuery } from './names-query.util';

/**
 * step8 (2026-12-03, user: "the internal system should look like QuickBooks and not show parent
 * name and sub-name"): the internal Rules tab's Names list laid out as QuickBooks lays out its
 * payees — one row per QuickBooks Vendor / Customer / Employee, by its DisplayName, with the
 * book's name or sub-name(s) linked to it underneath. Part 2 (same day, user: "only the names
 * which are in QuickBooks should be shown"): nothing else is a row — not a name QuickBooks lacks,
 * not a wrapper, not a one-time split's sub-name — and a sub-name is served WITHOUT its parent.
 * A payee with nothing linked is `empty` (its book name is made when staff open it).
 */

export type PayeeType = QboPayee['type'];

/** A book entry a QuickBooks payee stands for — opened in the name editor. */
export type PayeeEntry =
  | { kind: 'name'; name: NameView }
  | { kind: 'sub'; sub: FlatSubName };

/** A sub-name as the flat list serves it: no parent name (QuickBooks has none). */
export type FlatSubName = Omit<SubNameView, 'parent'>;

export interface PayeeRow {
  /** `q:<QuickBooks id>`. */
  key: string;
  /** QuickBooks' DisplayName. */
  displayName: string;
  type: PayeeType;
  qboId: string;
  /** Nothing of the book is linked to it yet (no transactions). */
  empty: boolean;
  /** A "<name>-mix" payee — one transaction in several categories. */
  mix: boolean;
  entries: PayeeEntry[];
  /**
   * step12 (requests #49 / #50): the book's name behind it when it stands for a whole name with
   * sub-names — two or more entries, all sub-names of it (it is merged as that name, and can be
   * separated), or none left (its sub-names have payees of their own now).
   */
  wrapper?: string;
  /** The categories of its entries (one, usually). */
  categories: string[];
  rows: number;
  total: number;
}

/** A link as stored on `LedgerName` / `SubName`. */
export interface StoredLink {
  qboId: string | null;
  splitKey?: string;
}

export type PayeeFilter = 'ALL' | PayeeType;

const lower = (s: string | null | undefined) => (s ?? '').toLowerCase();
const isMix = (name: string) => /-mix\s*$/i.test(name);

/** Every row of the list, A–Z as QuickBooks sorts them (before any filter or search). */
export function buildPayeeRows(input: {
  payees: readonly QboPayee[];
  names: readonly NameView[];
  subs: readonly SubNameView[];
  /** By name, trimmed and lower-cased (`nameTaxKey`). */
  nameLinks: ReadonlyMap<string, StoredLink>;
  /** By sub-name id. */
  subLinks: ReadonlyMap<number, StoredLink>;
}): PayeeRow[] {
  const live = new Set(input.payees.map((p) => p.id));
  const linked = new Map<string, PayeeEntry[]>();
  const parents = new Map<string, Set<string>>();
  const add = (qboId: string | null | undefined, entry: PayeeEntry) => {
    if (qboId && live.has(qboId))
      linked.set(qboId, [...(linked.get(qboId) ?? []), entry]);
  };
  // A name is hidden behind ORDINARY sub-names — they hold its rows.
  const wrappers = new Set(
    input.subs
      .filter((s) => !input.subLinks.get(s.id)?.splitKey)
      .map((s) => lower(s.parent)),
  );
  for (const sub of input.subs) {
    const link = input.subLinks.get(sub.id);
    if (link?.splitKey) continue;
    const { parent, ...flat } = sub;
    add(link?.qboId, { kind: 'sub', sub: flat });
    if (link?.qboId)
      parents.set(
        link.qboId,
        (parents.get(link.qboId) ?? new Set()).add(parent),
      );
  }
  for (const name of input.names) {
    if (name.unclarified) continue;
    if (wrappers.has(lower(name.name))) {
      const id = input.nameLinks.get(name.name.trim().toLowerCase())?.qboId;
      if (id && !linked.has(id)) parents.set(id, new Set([name.name]));
      continue;
    }
    add(input.nameLinks.get(name.name.trim().toLowerCase())?.qboId, {
      kind: 'name',
      name,
    });
  }
  return input.payees
    .map((p) => {
      const row = rowOf(p, linked.get(p.id) ?? []);
      const names = parents.get(p.id);
      const whole =
        names?.size === 1 &&
        row.entries.length !== 1 &&
        row.entries.every((e) => e.kind === 'sub');
      return whole ? { ...row, wrapper: [...names][0] } : row;
    })
    .sort((a, b) =>
      a.displayName.localeCompare(b.displayName, undefined, {
        sensitivity: 'base',
        numeric: true,
      }),
    );
}

export function rowOf(p: QboPayee, entries: PayeeEntry[]): PayeeRow {
  const categories = [
    ...new Set(
      entries.map((e) => (e.kind === 'sub' ? e.sub.category : e.name.category)),
    ),
  ];
  let rows = 0;
  let cents = 0;
  for (const e of entries) {
    const v = e.kind === 'sub' ? e.sub : e.name;
    rows += v.rows;
    cents += Math.round(v.total * 100);
  }
  return {
    key: `q:${p.id}`,
    displayName: p.name,
    type: p.type,
    qboId: p.id,
    empty: entries.length === 0,
    mix: isMix(p.name),
    entries,
    categories,
    rows,
    total: cents / 100,
  };
}

/** Whether a row is kept by the search (its QuickBooks name, its entries, their descriptions). */
export function payeeMatches(
  row: PayeeRow,
  view: Pick<NamesView, 'subDescriptions'>,
  query: Pick<NamesQuery, 'q' | 'hits'>,
): boolean {
  const q = query.q;
  if (!q) return true;
  if (lower(row.displayName).includes(q)) return true;
  return row.entries.some((e) =>
    e.kind === 'name'
      ? nameMatches(e.name, [], view, query)
      : lower(e.sub.name).includes(q) ||
        lower(e.sub.category).includes(q) ||
        (view.subDescriptions[e.sub.id] ?? []).some((d) =>
          lower(d.description).includes(q),
        ),
  );
}

export const payeeFilterOf = (row: PayeeRow): PayeeFilter => row.type;

/** The chip counts of the searched list: All and per type. */
export function payeeCounts(rows: readonly PayeeRow[]): Record<string, number> {
  const counts: Record<string, number> = {
    ALL: rows.length,
    Customer: 0,
    Vendor: 0,
    Employee: 0,
  };
  for (const r of rows) counts[payeeFilterOf(r)]++;
  return counts;
}

export function parsePayeeFilter(raw: unknown): PayeeFilter {
  return raw === 'Customer' || raw === 'Vendor' || raw === 'Employee'
    ? raw
    : 'ALL';
}
