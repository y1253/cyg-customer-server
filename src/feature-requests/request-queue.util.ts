/**
 * step8 (2026-12-10): the order requests are worked in. Pure, so it is tested — and COPIED
 * into the internal API (`internal/server/src/feature-requests/request-queue.util.ts`); keep
 * the two the same.
 *
 * 1. Bugs before features; inside each, the most people first, then the oldest (then the id).
 * 2. A row an admin pinned keeps its spot (`pinnedPosition`, 1 = first; clamped to the list);
 *    the others fill the gaps in the order above. Two pins on one spot: the older pin first.
 */
export interface QueueRow {
  id: number;
  type: string;
  people: number;
  createdAt: Date;
  pinnedPosition: number | null;
}

export function autoOrder(a: QueueRow, b: QueueRow): number {
  const bugA = a.type === 'BUG' ? 0 : 1;
  const bugB = b.type === 'BUG' ? 0 : 1;
  if (bugA !== bugB) return bugA - bugB;
  if (a.people !== b.people) return b.people - a.people;
  const t = a.createdAt.getTime() - b.createdAt.getTime();
  if (t !== 0) return t;
  return a.id - b.id;
}

/** The rows' ids, first in line first. */
export function queueOrder(rows: QueueRow[]): number[] {
  const free = rows.filter((r) => r.pinnedPosition === null).sort(autoOrder);
  const pinned = rows
    .filter((r) => r.pinnedPosition !== null)
    .sort(
      (a, b) =>
        (a.pinnedPosition ?? 0) - (b.pinnedPosition ?? 0) || a.id - b.id,
    );
  const slots: Array<number | null> = new Array<number | null>(
    rows.length,
  ).fill(null);
  for (const p of pinned) {
    let i = Math.min(Math.max((p.pinnedPosition ?? 1) - 1, 0), rows.length - 1);
    // Taken: the next free spot after it, else the nearest before it.
    let j = i;
    while (j < rows.length && slots[j] !== null) j++;
    if (j === rows.length) {
      j = i;
      while (j >= 0 && slots[j] !== null) j--;
    }
    i = j;
    slots[i] = p.id;
  }
  let next = 0;
  return slots.map((s) => (s !== null ? s : free[next++].id));
}

/** Statuses a request is in the queue with. */
export const QUEUED_STATUSES: readonly string[] = ['OPEN', 'VIEWED', 'PLANNED'];
