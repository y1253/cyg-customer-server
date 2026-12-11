import { queueOrder, type QueueRow } from './request-queue.util';

const day = (n: number) => new Date(Date.UTC(2026, 11, n));
const row = (
  id: number,
  type: string,
  people: number,
  created: number,
  pinnedPosition: number | null = null,
): QueueRow => ({ id, type, people, createdAt: day(created), pinnedPosition });

describe('queueOrder (step8)', () => {
  it('puts bugs first, then the most people, then the oldest', () => {
    expect(
      queueOrder([
        row(1, 'FEATURE', 9, 1),
        row(2, 'BUG', 1, 5),
        row(3, 'BUG', 3, 6),
        row(4, 'BUG', 3, 2),
        row(5, 'FEATURE', 9, 0),
      ]),
    ).toEqual([4, 3, 2, 5, 1]);
  });

  it('keeps a pinned row at its spot and fills around it', () => {
    expect(
      queueOrder([
        row(1, 'BUG', 5, 1),
        row(2, 'BUG', 2, 1),
        row(3, 'FEATURE', 1, 1, 1),
      ]),
    ).toEqual([3, 1, 2]);
  });

  it('a pinned row stays put when a bigger bug arrives', () => {
    const rows = [row(1, 'FEATURE', 1, 1, 1), row(2, 'BUG', 1, 2)];
    expect(queueOrder(rows)).toEqual([1, 2]);
    expect(queueOrder([...rows, row(3, 'BUG', 3, 3)])).toEqual([1, 3, 2]);
  });

  it('clamps a pin past the end, and two pins on one spot do not collide', () => {
    expect(queueOrder([row(1, 'BUG', 1, 1), row(2, 'FEATURE', 1, 1, 9)])).toEqual(
      [1, 2],
    );
    expect(
      queueOrder([
        row(1, 'BUG', 1, 1, 1),
        row(2, 'BUG', 1, 1, 1),
        row(3, 'BUG', 9, 1),
      ]),
    ).toEqual([1, 2, 3]);
  });

  it('handles an empty queue', () => {
    expect(queueOrder([])).toEqual([]);
  });
});
