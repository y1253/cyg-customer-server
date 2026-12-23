/** One transaction, as either side of the match sees it. */
export interface AdoptTxn {
  /** YYYY-MM-DD */
  date: string;
  cents: number;
  description: string;
}

/** How far apart the two connections may date one transaction (days). */
export const ADOPT_DAYS = 3;

const DAY_MS = 86_400_000;
const time = (d: string) => Date.parse(`${d}T00:00:00Z`);
const text = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * step12 (2026-12-23, request #48): the same card connected again — which row of the disconnected
 * connection each of the new one's transactions IS. Same amount, at most ADOPT_DAYS apart, each
 * used once; the same description wins, then the closest day. Without the same description only a
 * pair that could be nothing else is taken (a wrong guess would lose a transaction).
 */
export function adoptMatches<
  R extends AdoptTxn & { id: number },
  T extends AdoptTxn & { id: string },
>(rows: readonly R[], txns: readonly T[]): Array<{ row: R; txn: T }> {
  const out: Array<{ row: R; txn: T }> = [];
  const usedRows = new Set<number>();
  const usedTxns = new Set<string>();
  const near = (r: R, t: T) =>
    r.cents === t.cents &&
    Math.abs(time(r.date) - time(t.date)) <= ADOPT_DAYS * DAY_MS;
  const take = (row: R, txn: T) => {
    usedRows.add(row.id);
    usedTxns.add(txn.id);
    out.push({ row, txn });
  };
  const pairs = rows
    .flatMap((r) =>
      txns
        .filter(
          (t) => near(r, t) && text(r.description) === text(t.description),
        )
        .map((t) => ({ r, t, gap: Math.abs(time(r.date) - time(t.date)) })),
    )
    .sort(
      (a, b) => a.gap - b.gap || a.r.id - b.r.id || (a.t.id < b.t.id ? -1 : 1),
    );
  for (const { r, t } of pairs)
    if (!usedRows.has(r.id) && !usedTxns.has(t.id)) take(r, t);
  const restRows = rows.filter((r) => !usedRows.has(r.id));
  const restTxns = txns.filter((t) => !usedTxns.has(t.id));
  for (const r of restRows) {
    const mine = restTxns.filter((t) => near(r, t));
    if (mine.length !== 1) continue;
    if (restRows.filter((x) => near(x, mine[0])).length === 1) take(r, mine[0]);
  }
  return out;
}
