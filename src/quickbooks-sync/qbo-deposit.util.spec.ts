import { depositProblem, depositUpdate } from './qbo-deposit.util';

describe('qbo-deposit.util (step12, 2026-12-23)', () => {
  it('leaves alone a deposit whose parts we do not keep', () => {
    expect(depositProblem({ Line: [{ Id: '1', Amount: 10 }] })).toBeNull();
    expect(
      depositProblem({ Line: [{ Amount: 10, LinkedTxn: [{ TxnId: '4' }] }] }),
    ).toMatch(/customer payments/);
    expect(
      depositProblem({ Line: [{ Amount: 2443.01 }, { Amount: -76.32 }] }),
    ).toMatch(/fee/);
    expect(depositProblem({ Line: [], CashBack: {} })).toMatch(/cash back/);
  });

  it('gives our lines the ids of theirs; a new line has none', () => {
    const live = { Line: [{ Id: '1', Amount: 10 }] };
    expect(
      depositUpdate(live, { Line: [{ Amount: 7 }, { Amount: 3 }] }),
    ).toEqual({
      full: false,
      body: { Line: [{ Amount: 7, Id: '1' }, { Amount: 3 }] },
    });
  });

  it('replaces the whole deposit when lines must go', () => {
    const live = {
      Id: '129',
      CurrencyRef: { value: 'CAD' },
      TotalAmt: 20,
      MetaData: {},
      Line: [
        { Id: '2', Amount: 10 },
        { Id: '1', Amount: 10 },
      ],
    };
    expect(depositUpdate(live, { Line: [{ Amount: 10 }] })).toEqual({
      full: true,
      body: {
        Id: '129',
        CurrencyRef: { value: 'CAD' },
        Line: [{ Amount: 10, Id: '2' }],
      },
    });
  });
});
