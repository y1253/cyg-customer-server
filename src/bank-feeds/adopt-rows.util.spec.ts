import { adoptMatches } from './adopt-rows.util';

const row = (id: number, date: string, cents: number, description = 'BP') => ({
  id,
  date,
  cents,
  description,
});
const txn = (id: string, date: string, cents: number, description = 'BP') => ({
  id,
  date,
  cents,
  description,
});
const ids = (r: ReturnType<typeof adoptMatches>) =>
  r.map((p) => [p.row.id, p.txn.id]);

describe('adoptMatches (request #48)', () => {
  it('pairs the same transaction once each, the closest day first', () => {
    expect(
      ids(
        adoptMatches(
          [row(1, '2026-11-02', -500), row(2, '2026-11-04', -500)],
          [txn('a', '2026-11-04', -500), txn('b', '2026-11-02', -500)],
        ),
      ),
    ).toEqual([
      [1, 'b'],
      [2, 'a'],
    ]);
  });

  it('never pairs another amount, or days too far apart', () => {
    expect(
      adoptMatches(
        [row(1, '2026-11-02', -500)],
        [txn('a', '2026-11-02', 500), txn('b', '2026-11-08', -500)],
      ),
    ).toEqual([]);
  });

  it('another description: only when it can be nothing else', () => {
    const r = row(1, '2026-11-02', -500, 'BP PHARMACY');
    expect(ids(adoptMatches([r], [txn('a', '2026-11-02', -500)]))).toEqual([
      [1, 'a'],
    ]);
    expect(
      adoptMatches(
        [r],
        [txn('a', '2026-11-02', -500), txn('b', '2026-11-03', -500)],
      ),
    ).toEqual([]);
  });
});
