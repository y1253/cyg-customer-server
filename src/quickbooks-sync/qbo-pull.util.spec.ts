import {
  changedInQbo,
  cleanPullTxns,
  groupLookAlikes,
  lookAlikeKey,
  mixBase,
  monthBounds,
  parentNameOf,
  payeeCategories,
  receivableRefile,
  sameBusiness,
} from './qbo-pull.util';

/** step11 part 8 (2026-11-30): "Sync from QuickBooks". */
describe('qbo-pull.util', () => {
  const AGENCE = [
    'Agence de mobilite durable montreal',
    'Agence de mobilite durable montreal - Travel',
    'Agence De Mobilite Durabl',
  ];

  it("treats C Y G INC's three Agence payees as one business", () => {
    expect(sameBusiness(AGENCE[0], AGENCE[1])).toBe(true);
    expect(sameBusiness(AGENCE[0], AGENCE[2])).toBe(true);
    expect(groupLookAlikes([...AGENCE, 'Walmart'])).toEqual([[0, 1, 2], [3]]);
  });

  it('a short name joins only by the " - " form', () => {
    expect(sameBusiness('metro', 'metro - Travel')).toBe(true);
    expect(sameBusiness('metro', 'metropolitan bank')).toBe(false);
    expect(sameBusiness('Walmart', 'Walmart Supercenter')).toBe(false);
    expect(sameBusiness('Staples', 'Home depot')).toBe(false);
  });

  it('names the group by the words they all start with', () => {
    expect(
      parentNameOf([
        { name: AGENCE[0], count: 13 },
        { name: AGENCE[1], count: 1 },
        { name: AGENCE[2], count: 1 },
      ]),
    ).toBe('Agence de mobilite');
    // a member that is the whole start names it
    expect(
      parentNameOf([
        { name: 'metro', count: 2 },
        { name: 'metro - Travel', count: 5 },
      ]),
    ).toBe('metro');
    // too short a start → the most used one
    expect(
      parentNameOf([
        { name: 'AB Cleaning Montreal', count: 1 },
        { name: 'AB Corp', count: 4 },
      ]),
    ).toBe('AB Corp');
  });

  it('normalises accents and punctuation', () => {
    expect(lookAlikeKey('Revenu Québec, Inc.')).toBe('revenu quebec inc');
  });

  it('knows our "-mix" payees', () => {
    expect(mixBase('Fooderie-mix')).toBe('Fooderie');
    expect(mixBase('Fooderie-Mixed Category')).toBeNull();
  });

  it('cleans what the internal API sent', () => {
    const [t, ...rest] = cleanPullTxns([
      {
        qboId: '41571',
        type: 'Purchase',
        date: '2026-09-17',
        cents: -175,
        bankKind: 'CREDIT_CARD',
        payee: { id: '628', type: 'Vendor', name: AGENCE[1] },
        lines: [{ accountId: '9', category: 'Travel', cents: 175 }],
        updatedAt: '2026-09-18T10:00:00-07:00',
      },
      { qboId: '1', date: 'bad', cents: 5 },
      { qboId: '2', date: '2026-01-01', cents: 0 },
      {
        qboId: '3',
        date: '2026-01-01',
        cents: 5,
        payee: { id: '1', type: 'Bank', name: 'x' },
      },
    ]);
    expect(t.payee).toEqual({ id: '628', type: 'Vendor', name: AGENCE[1] });
    expect(t.bankKind).toBe('CREDIT_CARD');
    expect(t.lines[0]).toMatchObject({ accountId: '9', category: 'Travel' });
    expect(rest).toHaveLength(1);
    expect(rest[0].payee).toBeNull();
  });

  it("counts each payee's categories, most used first", () => {
    const txns = cleanPullTxns(
      ['Auto Expenses', 'Auto Expenses', 'Travel'].map((c, i) => ({
        qboId: String(i),
        date: '2026-01-0' + (i + 1),
        cents: -100,
        payee: { id: '47', type: 'Vendor', name: AGENCE[0] },
        lines: [{ category: c, cents: 100 }],
      })),
    );
    const got = payeeCategories(txns).get('Vendor:47')!;
    expect(got.categories).toEqual(['Auto Expenses', 'Travel']);
    expect(got.count).toBe(3);
  });

  it("takes QuickBooks' version only when it changed after our sync", () => {
    const synced = new Date('2026-11-23T12:00:00Z');
    expect(changedInQbo('2026-11-23T12:00:30Z', synced)).toBe(false);
    expect(changedInQbo('2026-11-24T09:00:00Z', synced)).toBe(true);
    expect(changedInQbo(null, synced)).toBe(false);
    expect(changedInQbo(null, null)).toBe(true);
  });

  it('gives a month its first and last day', () => {
    expect(monthBounds('2024-02-10')).toEqual({
      start: '2024-02-01',
      end: '2024-02-29',
    });
  });

  it('step8 part 2: customer money keeps its source A/R and re-files a row still under it once', () => {
    const [t] = cleanPullTxns([
      {
        qboId: '900',
        type: 'Deposit',
        date: '2026-11-02',
        cents: 50000,
        lines: [
          {
            accountId: '41',
            category: 'Services',
            categoryType: 'Income',
            cents: 50000,
            sourceCategory: 'Accounts Receivable (A/R)',
          },
        ],
        locked: true,
      },
    ]);
    expect(t.lines[0].sourceCategory).toBe('Accounts Receivable (A/R)');
    const ours = (c: string) => c;
    expect(receivableRefile(t, 'Accounts Receivable (A/R)', ours)).toBe(true);
    expect(receivableRefile(t, 'Services', ours)).toBe(false);
    expect(receivableRefile(t, 'Rent', ours)).toBe(false);
    const plain = {
      ...t,
      lines: [{ ...t.lines[0], sourceCategory: undefined }],
    };
    expect(receivableRefile(plain, 'Accounts Receivable (A/R)', ours)).toBe(
      false,
    );
  });
});
