import { descriptionKey } from './name-memory.util';

/**
 * 2026-12-30: a statement uploaded twice (the same file, a re-download, a cropped copy, or a
 * statement whose period overlaps one already read) must not put its transactions in the
 * books twice. Each row read off the new statement is matched against the rows ALREADY in
 * the books for the same account (from the account's OTHER read statements):
 *
 *  1. same day + same amount (to the cent) — a row with the same description key first;
 *  2. else, ±`DATE_TOLERANCE_DAYS` days, but only when the amount AND the description key
 *     both match (a bank prints the transaction date on one statement, the posting date on
 *     the other).
 *
 * Matching is ONE-TO-ONE (counted, not "does it exist"): two real $4.50 coffees on one day
 * against one already in the books post one. A row with no date is never matched. Rows the
 * customer kept before (`kept`) are posted whatever they match. Pure.
 */
export const DATE_TOLERANCE_DAYS = 2;
const DAY_MS = 86_400_000;

export interface NewRowKey {
  /** Its index in the statement's rows. */
  index: number;
  /** YYYY-MM-DD (posting date, else pending date); null = no date, never matched. */
  day: string | null;
  cents: number;
  description: string;
}

export interface ExistingRowKey {
  id: number;
  statementId: number;
  day: string | null;
  cents: number;
  description: string;
}

/** A row the customer posted anyway — matched against the new rows by the same key. */
export interface KeptKey {
  day: string | null;
  cents: number;
  description: string;
}

export interface DuplicateMatch {
  index: number;
  matchedTransactionId: number;
  matchedStatementId: number;
}

const dayNumber = (day: string): number =>
  Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/** The rows of `rows` that are already in the books (`existing`), each matched once. */
export function findDuplicateRows(
  rows: readonly NewRowKey[],
  existing: readonly ExistingRowKey[],
  kept: readonly KeptKey[] = [],
): DuplicateMatch[] {
  const newRows = rows.map((r) => ({
    ...r,
    key: descriptionKey(r.description),
  }));
  const pool = existing
    .filter((e) => e.day !== null)
    .map((e) => ({ ...e, key: descriptionKey(e.description), used: false }));

  // Kept rows are posted whatever they match: the same key takes one new row each.
  const forced = new Set<number>();
  for (const k of kept) {
    const key = descriptionKey(k.description);
    const hit =
      newRows.find(
        (r) =>
          !forced.has(r.index) &&
          r.day === k.day &&
          r.cents === k.cents &&
          r.key === key,
      ) ??
      newRows.find(
        (r) => !forced.has(r.index) && r.day === k.day && r.cents === k.cents,
      );
    if (hit) forced.add(hit.index);
  }

  const out = new Map<number, DuplicateMatch>();
  const take = (r: (typeof newRows)[number], e: (typeof pool)[number]) => {
    e.used = true;
    out.set(r.index, {
      index: r.index,
      matchedTransactionId: e.id,
      matchedStatementId: e.statementId,
    });
  };
  const candidates = newRows.filter(
    (r) => r.day !== null && !forced.has(r.index),
  );

  // 1. Same day + amount: the same description key first, then any.
  for (const sameKey of [true, false]) {
    for (const r of candidates) {
      if (out.has(r.index)) continue;
      const e = pool.find(
        (p) =>
          !p.used &&
          p.day === r.day &&
          p.cents === r.cents &&
          (!sameKey || p.key === r.key),
      );
      if (e) take(r, e);
    }
  }

  // 2. A few days apart: amount AND a (non-empty) description key must match; nearest first.
  for (const r of candidates) {
    if (out.has(r.index) || !r.key) continue;
    const d = dayNumber(r.day!);
    let best: (typeof pool)[number] | undefined;
    let bestGap = Infinity;
    for (const p of pool) {
      if (p.used || p.cents !== r.cents || p.key !== r.key) continue;
      const gap = Math.abs(dayNumber(p.day!) - d);
      if (gap <= DATE_TOLERANCE_DAYS && gap < bestGap) {
        best = p;
        bestGap = gap;
      }
    }
    if (best) take(r, best);
  }

  return [...out.values()].sort((a, b) => a.index - b.index);
}

/** The dates to look for already-booked rows in: the new rows' days ± the tolerance. */
export function matchWindow(
  rows: readonly NewRowKey[],
): { from: Date; to: Date } | null {
  const days = rows
    .map((r) => r.day)
    .filter((d): d is string => d !== null)
    .sort();
  if (!days.length) return null;
  const from = new Date(
    Date.parse(`${days[0]}T00:00:00Z`) - DATE_TOLERANCE_DAYS * DAY_MS,
  );
  const to = new Date(
    Date.parse(`${days[days.length - 1]}T00:00:00Z`) +
      DATE_TOLERANCE_DAYS * DAY_MS,
  );
  return { from, to };
}

/** One skipped row as stored on `BankStatement.duplicateRows`. */
export interface StoredDuplicate<Row = Record<string, unknown>> {
  index: number;
  row: Row;
  matchedTransactionId: number;
  matchedStatementId: number;
  /** The customer posted it anyway (`keepDuplicate`). */
  kept?: boolean;
}

/** `BankStatement.duplicateRows` read back; anything malformed is dropped. */
export function storedDuplicates(json: unknown): StoredDuplicate[] {
  if (!Array.isArray(json)) return [];
  return json.filter(
    (d): d is StoredDuplicate =>
      !!d &&
      typeof d === 'object' &&
      typeof (d as StoredDuplicate).index === 'number' &&
      !!(d as StoredDuplicate).row &&
      typeof (d as StoredDuplicate).row === 'object',
  );
}
