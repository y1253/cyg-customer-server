import type { QboPayee } from '../quickbooks-sync/qbo-relink.util';
import type { SubNameView } from './sub-names.service';
import type { NameView, NamesView } from './tax.service';
import { nameMatches, type NamesQuery } from './names-query.util';

/**
 * step8 (2026-12-03, user: "the internal system should look like QuickBooks and not show parent
 * name and sub-name"): the internal Rules tab's Names list laid out as QuickBooks lays out its
 * payees — one row per QuickBooks Vendor / Customer / Employee, by its DisplayName, with the
 * book's name or sub-name(s) linked to it underneath; then each name / sub-name QuickBooks does
 * not have yet, named as the push will name it. A name with sub-names (a wrapper) is never a row
 * — QuickBooks has no such thing — and neither is a one-time split's sub-name.
 */

export type PayeeType = QboPayee['type'];

/** A book entry a QuickBooks payee stands for — opened in the name editor. */
export type PayeeEntry =
  | { kind: 'name'; name: NameView }
  | { kind: 'sub'; sub: SubNameView };

export interface PayeeRow {
  /** `q:<QuickBooks id>`, or `n:<name>` / `s:<sub-name id>` for one not in QuickBooks yet. */
  key: string;
  /** QuickBooks' DisplayName, else the name the push will give it. */
  displayName: string;
  /** null = not in QuickBooks yet. */
  type: PayeeType | null;
  qboId: string | null;
  /** A "<name>-mix" payee — one transaction in several categories. */
  mix: boolean;
  entries: PayeeEntry[];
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

export type PayeeFilter = 'ALL' | PayeeType | 'NONE';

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
  const live = new Map(input.payees.map((p) => [p.id, p]));
  const linked = new Map<string, PayeeEntry[]>();
  const out: PayeeRow[] = [];
  const add = (qboId: string | null | undefined, entry: PayeeEntry) => {
    if (qboId && live.has(qboId)) {
      linked.set(qboId, [...(linked.get(qboId) ?? []), entry]);
      return;
    }
    out.push(
      rowOf(
        entry.kind === 'sub' ? `s:${entry.sub.id}` : `n:${entry.name.name}`,
        entry.kind === 'sub' ? entry.sub.name : entry.name.name,
        null,
        null,
        [entry],
      ),
    );
  };
  // A name is hidden only behind ORDINARY sub-names — they hold its rows (a one-time split's
  // sub-name alone never does).
  const wrappers = new Set(
    input.subs
      .filter((s) => !input.subLinks.get(s.id)?.splitKey)
      .map((s) => lower(s.parent)),
  );
  for (const sub of input.subs) {
    const link = input.subLinks.get(sub.id);
    if (link?.splitKey) continue;
    add(link?.qboId, { kind: 'sub', sub });
  }
  for (const name of input.names) {
    if (name.unclarified || wrappers.has(lower(name.name))) continue;
    add(input.nameLinks.get(name.name.trim().toLowerCase())?.qboId, {
      kind: 'name',
      name,
    });
  }
  for (const p of input.payees)
    out.push(
      rowOf(`q:${p.id}`, p.name, p.type, p.id, linked.get(p.id) ?? []),
    );
  return out.sort((a, b) =>
    a.displayName.localeCompare(b.displayName, undefined, {
      sensitivity: 'base',
      numeric: true,
    }),
  );
}

function rowOf(
  key: string,
  displayName: string,
  type: PayeeType | null,
  qboId: string | null,
  entries: PayeeEntry[],
): PayeeRow {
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
    key,
    displayName,
    type,
    qboId,
    mix: isMix(displayName),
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

export const payeeFilterOf = (row: PayeeRow): PayeeFilter => row.type ?? 'NONE';

/** The chip counts of the searched list: All and per type ("NONE" = not in QuickBooks yet). */
export function payeeCounts(rows: readonly PayeeRow[]): Record<string, number> {
  const counts: Record<string, number> = {
    ALL: rows.length,
    Customer: 0,
    Vendor: 0,
    Employee: 0,
    NONE: 0,
  };
  for (const r of rows) counts[payeeFilterOf(r)]++;
  return counts;
}

export function parsePayeeFilter(raw: unknown): PayeeFilter {
  return raw === 'Customer' ||
    raw === 'Vendor' ||
    raw === 'Employee' ||
    raw === 'NONE'
    ? raw
    : 'ALL';
}
