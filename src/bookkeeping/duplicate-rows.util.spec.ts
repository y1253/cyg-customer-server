import {
  findDuplicateRows,
  matchWindow,
  storedDuplicates,
  type ExistingRowKey,
  type NewRowKey,
} from './duplicate-rows.util';

const row = (
  index: number,
  day: string | null,
  cents: number,
  description = 'POS WALMART TORONTO',
): NewRowKey => ({ index, day, cents, description });

const booked = (
  id: number,
  day: string | null,
  cents: number,
  description = 'POS WALMART TORONTO',
  statementId = 1,
): ExistingRowKey => ({ id, statementId, day, cents, description });

describe('findDuplicateRows', () => {
  it('matches every row of an exact copy', () => {
    const existing = [
      booked(10, '2026-03-02', -4500, 'POS WALMART #1234'),
      booked(11, '2026-03-05', 120000, 'PAYROLL DEPOSIT'),
      booked(12, '2026-03-09', -1999, 'NETFLIX.COM'),
    ];
    const rows = [
      row(0, '2026-03-02', -4500, 'POS WALMART #1234'),
      row(1, '2026-03-05', 120000, 'PAYROLL DEPOSIT'),
      row(2, '2026-03-09', -1999, 'NETFLIX.COM'),
    ];
    expect(
      findDuplicateRows(rows, existing).map((m) => m.matchedTransactionId),
    ).toEqual([10, 11, 12]);
  });

  it('matches only the rows a partial (cropped) copy has, and leaves new ones', () => {
    const existing = [
      booked(10, '2026-03-02', -4500),
      booked(11, '2026-03-05', 120000, 'PAYROLL'),
    ];
    const rows = [
      row(0, '2026-03-05', 120000, 'PAYROLL'),
      row(1, '2026-04-01', -800, 'COFFEE'),
    ];
    expect(findDuplicateRows(rows, existing)).toEqual([
      { index: 0, matchedTransactionId: 11, matchedStatementId: 1 },
    ]);
  });

  it('counts: two real identical transactions against one booked posts one', () => {
    const existing = [booked(10, '2026-03-02', -450, 'TIM HORTONS')];
    const rows = [
      row(0, '2026-03-02', -450, 'TIM HORTONS'),
      row(1, '2026-03-02', -450, 'TIM HORTONS'),
    ];
    const matches = findDuplicateRows(rows, existing);
    expect(matches).toHaveLength(1);
    expect(matches[0].index).toBe(0);
  });

  it('never matches the same day with a different amount', () => {
    const existing = [booked(10, '2026-03-02', -4500)];
    expect(findDuplicateRows([row(0, '2026-03-02', -4501)], existing)).toEqual(
      [],
    );
  });

  it('matches a posting date a day or two off when amount and description agree', () => {
    const existing = [booked(10, '2026-03-02', -4500, 'POS WALMART 0302')];
    expect(
      findDuplicateRows(
        [row(0, '2026-03-04', -4500, 'POS WALMART 0304')],
        existing,
      ),
    ).toHaveLength(1);
  });

  it('does not match a shifted date when the description differs, or past the tolerance', () => {
    const existing = [booked(10, '2026-03-02', -4500, 'WALMART')];
    expect(
      findDuplicateRows([row(0, '2026-03-03', -4500, 'COSTCO')], existing),
    ).toEqual([]);
    expect(
      findDuplicateRows([row(0, '2026-03-05', -4500, 'WALMART')], existing),
    ).toEqual([]);
  });

  it('prefers the booked row with the same description on the same day', () => {
    const existing = [
      booked(10, '2026-03-02', -1000, 'COSTCO'),
      booked(11, '2026-03-02', -1000, 'WALMART'),
    ];
    const [m] = findDuplicateRows(
      [row(0, '2026-03-02', -1000, 'WALMART')],
      existing,
    );
    expect(m.matchedTransactionId).toBe(11);
  });

  it('never matches a row with no date', () => {
    expect(
      findDuplicateRows([row(0, null, -4500)], [booked(10, null, -4500)]),
    ).toEqual([]);
  });

  it('posts a row the customer kept, whatever it matches', () => {
    const existing = [
      booked(10, '2026-03-02', -450, 'TIM HORTONS'),
      booked(11, '2026-03-02', -450, 'TIM HORTONS'),
    ];
    const rows = [
      row(0, '2026-03-02', -450, 'TIM HORTONS'),
      row(1, '2026-03-02', -450, 'TIM HORTONS'),
    ];
    const kept = [
      { day: '2026-03-02', cents: -450, description: 'TIM HORTONS' },
    ];
    const matches = findDuplicateRows(rows, existing, kept);
    expect(matches.map((m) => m.index)).toEqual([1]);
  });

  it('finds nothing when nothing is booked (a re-read of the only statement)', () => {
    expect(findDuplicateRows([row(0, '2026-03-02', -4500)], [])).toEqual([]);
  });
});

describe('matchWindow', () => {
  it('spans the rows’ days ± the tolerance', () => {
    const w = matchWindow([
      row(0, '2026-03-05', 1),
      row(1, '2026-03-01', 1),
      row(2, null, 1),
    ]);
    expect(w?.from.toISOString().slice(0, 10)).toBe('2026-02-27');
    expect(w?.to.toISOString().slice(0, 10)).toBe('2026-03-07');
  });

  it('is null with no dated row', () => {
    expect(matchWindow([row(0, null, 1)])).toBeNull();
  });
});

describe('storedDuplicates', () => {
  it('drops anything malformed', () => {
    expect(storedDuplicates(null)).toEqual([]);
    expect(
      storedDuplicates([
        {
          index: 1,
          row: { amount: '1.00' },
          matchedTransactionId: 2,
          matchedStatementId: 3,
        },
        { index: 'x' },
      ]),
    ).toHaveLength(1);
  });
});
