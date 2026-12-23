import type { TransactionView } from './bookkeeping.service';
import { pageOfFamilies, queryLedger } from './ledger-query.util';

const row = (over: Partial<TransactionView>): TransactionView => ({
  key: `t:${over.id}`,
  id: 0,
  statementId: 1,
  pendingDate: null,
  postingDate: '2026-01-10',
  description: 'POS WALMART 1234',
  name: 'Walmart',
  amount: -10,
  offsetAccount: 'Office Expense',
  debitAccount: 'Office Expense',
  creditAccount: 'TD 1234',
  statementLabel: 'TD 1234 · Jan 2026',
  ...over,
});

const ctx = { periodEnd: new Map<number, string | null>([[1, '2026-01-31']]) };

describe('queryLedger', () => {
  const book = [
    row({ id: 1, amount: -60 }),
    row({
      id: 10,
      key: 's:10',
      kind: 'split',
      splitOfId: 1,
      amount: -40,
      offsetAccount: 'GST',
    }),
    row({
      id: 2,
      name: 'Staples',
      description: 'STAPLES 99',
      amount: -5,
      postingDate: '2026-02-01',
    }),
    row({
      id: 3,
      name: null,
      description: 'BANK FEE',
      amount: -1,
      offsetAccount: 'Bank Fees',
    }),
  ];

  it('keeps a transaction and its splits together and adds the splits back as fullAmount', () => {
    const { families, summary } = queryLedger(book, {}, ctx);
    expect(families.map((f) => f.map((t) => t.id))).toEqual([
      [1, 10],
      [2],
      [3],
    ]);
    expect(families[0][0].fullAmount).toBe(-100);
    expect(summary).toMatchObject({
      txCount: 3,
      splitCount: 1,
      allTx: 3,
      net: -106,
      homeNet: null,
      families: 3,
    });
    expect(summary.byCategory[0]).toEqual({
      category: 'Office Expense',
      rows: 2,
      total: -65,
      homeTotal: -65,
    });
  });

  it('searches every row, and a name keeps the whole family', () => {
    expect(
      queryLedger(book, { q: 'staples' }, ctx)
        .families.flat()
        .map((t) => t.id),
    ).toEqual([2]);
    expect(
      queryLedger(book, { name: 'walmart' }, ctx)
        .families.flat()
        .map((t) => t.id),
    ).toEqual([1, 10]);
    expect(
      queryLedger(book, { name: 'Unclarified name' }, ctx)
        .families.flat()
        .map((t) => t.id),
    ).toEqual([3]);
  });

  it('filters by description key, range and column, and sorts by family head', () => {
    expect(
      queryLedger(book, { description: 'POS WALMART 999' }, ctx).summary
        .txCount,
    ).toBe(1);
    expect(
      queryLedger(book, { from: '2026-02-01' }, ctx)
        .families.flat()
        .map((t) => t.id),
    ).toEqual([2]);
    const sorted = queryLedger(
      book,
      { sort: { key: 'amount', dir: 'asc' } },
      ctx,
    ).families;
    expect(sorted.map((f) => f[0].id)).toEqual([1, 2, 3]);
    const folded = queryLedger(
      book,
      { folded: true, filters: { amount: { max: -50 } } },
      ctx,
    ).families;
    expect(folded.map((f) => f[0].id)).toEqual([1]);
    expect(
      queryLedger(
        book,
        { filters: { amount: { max: -50 } } },
        ctx,
      ).families.map((f) => f[0].id),
    ).toEqual([1]);
    expect(
      queryLedger(book, { filters: { amount: { max: -70 } } }, ctx).families,
    ).toEqual([]);
  });

  it('step8 (2026-12-20): a DATE column filters by a date range and sorts by date', () => {
    const answers: Record<number, string> = { 1: '2026-03-05', 2: '2026-01-20' };
    const dctx = {
      ...ctx,
      columns: [{ id: 7, type: 'DATE' }],
      answerText: (_c: number, id: number) => answers[id] ?? null,
    };
    const ids = (q: Parameters<typeof queryLedger>[1]) =>
      queryLedger(book, q, dctx).families.map((f) => f[0].id);
    expect(ids({ filters: { c7: { from: '2026-02-01', to: '2026-03-31' } } })).toEqual([1]);
    // A row with no date never passes a date range.
    expect(ids({ filters: { c7: { from: '2026-01-01' } } })).toEqual([1, 2]);
    expect(ids({ sort: { key: 'c7', dir: 'asc' } })).toEqual([2, 1, 3]);
  });

  it('pages by family, never cutting one', () => {
    const { families } = queryLedger(book, {}, ctx);
    expect(pageOfFamilies(families, 0, 1)).toMatchObject({ nextOffset: 1 });
    expect(pageOfFamilies(families, 0, 1).rows.map((t) => t.id)).toEqual([
      1, 10,
    ]);
    expect(pageOfFamilies(families, 2, 5)).toMatchObject({ nextOffset: null });
  });
});

// step8 (2026-12-22, request #43): an account's ledger keeps only its own parts of a split.
describe('queryLedger — split parts in an account view', () => {
  const sale = (over: Partial<TransactionView>) =>
    row({
      name: 'Acme',
      description: 'DEPOSIT ACME',
      creditAccount: 'Sales',
      debitAccount: 'TD 1234',
      offsetAccount: 'Sales',
      ...over,
    });
  const book = [
    sale({ id: 1, amount: 100 }),
    sale({
      id: 11,
      key: 's:11',
      kind: 'split',
      splitOfId: 1,
      amount: 5,
      offsetAccount: 'GST',
      creditAccount: 'GST',
    }),
    sale({
      id: 12,
      key: 's:12',
      kind: 'split',
      splitOfId: 1,
      amount: 9.98,
      offsetAccount: 'QST',
      creditAccount: 'QST',
    }),
    sale({ id: 2, amount: 50, postingDate: '2026-01-12' }),
    sale({
      id: 21,
      key: 's:21',
      kind: 'split',
      splitOfId: 2,
      amount: 2.5,
      offsetAccount: 'GST',
      creditAccount: 'GST',
    }),
    sale({ id: 3, amount: 7 }),
  ];
  const ids = (fs: { id: number; outside?: boolean }[][]) =>
    fs.map((f) => f.map((t) => (t.outside ? `(${t.id})` : `${t.id}`)));

  it('says which part of its split each kept row is', () => {
    const { families } = queryLedger(book, { account: 'Sales' }, ctx);
    expect(ids(families)).toEqual([['1'], ['2'], ['3']]);
    expect(families[0][0].splitPart).toEqual({ index: 1, count: 3, topId: 1 });
    expect(families[1][0].splitPart).toEqual({ index: 1, count: 2, topId: 2 });
    expect(families[2][0].splitPart).toBeUndefined();
    const gst = queryLedger(book, { account: 'GST' }, ctx).families;
    expect(gst[0][0].splitPart).toEqual({ index: 2, count: 3, topId: 1 });
  });

  it('expand all adds the other parts, outside and never counted', () => {
    const plain = queryLedger(book, { account: 'Sales' }, ctx).summary;
    const { families, summary } = queryLedger(
      book,
      { account: 'Sales', expand: 'all' },
      ctx,
    );
    expect(ids(families)).toEqual([
      ['1', '(11)', '(12)'],
      ['2', '(21)'],
      ['3'],
    ]);
    expect(summary).toEqual(plain);
    expect(families[0][1].splitPart).toEqual({ index: 2, count: 3, topId: 1 });
  });

  it('expands only the families asked for', () => {
    const { families } = queryLedger(
      book,
      { account: 'Sales', expand: [2] },
      ctx,
    );
    expect(ids(families)).toEqual([['1'], ['2', '(21)'], ['3']]);
  });

  it('gives a lone split its transaction back, first', () => {
    const { families, summary } = queryLedger(
      book,
      { account: 'QST', expand: [1] },
      ctx,
    );
    expect(ids(families)).toEqual([['(1)', '(11)', '12']]);
    expect(summary.net).toBe(9.98);
  });

  it('adds nothing when no filter cut the family', () => {
    const { families } = queryLedger(book, { expand: 'all' }, ctx);
    expect(families.flat().some((t) => t.outside)).toBe(false);
  });
});
