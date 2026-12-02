import type { ExtractedTransaction } from './ledger.util';
import { setAsideOffBalance } from './off-balance.util';
import { assemble, type PageReading } from './statement-extractor';

const tx = (
  description: string,
  amount: number,
  balanceAfter: number | null,
  outsideBalance?: boolean,
) => ({
  pendingDate: null,
  postingDate: '2026-09-01',
  description,
  amount,
  balanceAfter,
  offsetAccount: 'Uncategorized',
  ...(outsideBalance ? { outsideBalance } : {}),
});

function page(over: Partial<PageReading>): PageReading {
  return {
    isBankStatement: true,
    accountName: 'EastRise 2909',
    bankName: 'EastRise',
    periodStart: '2026-08-08',
    periodEnd: '2026-09-06',
    stated: {
      openingBalance: null,
      closingBalance: null,
      totalDeposits: null,
      totalWithdrawals: null,
      depositCount: null,
      withdrawalCount: null,
    },
    transactions: [],
    ...over,
  };
}

describe('setAsideOffBalance', () => {
  it('takes out only the flagged rows and leaves untouched pages as they are', () => {
    const p1 = page({ transactions: [tx('A', -1, null)] });
    const p2 = page({
      transactions: [tx('B', 2, null), tx('C', 3, null, true)],
    });
    const out = setAsideOffBalance<ExtractedTransaction, PageReading>([p1, p2]);
    expect(out.pages[0]).toBe(p1);
    expect(out.pages[1].transactions.map((t) => t.description)).toEqual(['B']);
    expect(out.setAside.map((t) => t.description)).toEqual(['C']);
  });
});

describe('assemble — a mortgage statement (EastRise #451, 2026-12-02)', () => {
  // The balance is the principal OWED; only the Note Balance line moves it.
  const mortgage = () =>
    page({
      accountKind: 'CREDIT_CARD',
      stated: {
        ...page({}).stated,
        openingBalance: 402166.56,
        closingBalance: 401582.29,
      },
      transactions: [
        tx('Dividends', 0.07, null, true),
        tx('Regular Payment - Note Interest', 2348.27, null, true),
        tx('Regular Payment - Note Balance', 584.27, 401582.29),
        tx('Regular Payment - Escrow Balance', 827.52, null, true),
      ],
    });

  it('sets the interest / escrow / dividend lines aside and checks out', () => {
    const out = assemble([mortgage()]);
    expect(out.verification.verification).toBe('VERIFIED');
    expect(out.accountKind).toBe('CREDIT_CARD');
    expect(out.offBalanceRows).toBe(3);
    expect(out.transactions.map((t) => t.amount)).toEqual([584.27]);
  });

  it('a principal read as money out is turned into a payment of what is owed', () => {
    const neg = mortgage();
    neg.accountKind = null;
    neg.transactions = neg.transactions.map((t) =>
      t.outsideBalance ? t : { ...t, amount: -t.amount },
    );
    const out = assemble([neg]);
    expect(out.verification.verification).toBe('VERIFIED');
    expect(out.accountKind).toBe('CREDIT_CARD');
    expect(out.transactions.map((t) => t.amount)).toEqual([584.27]);
  });

  it('every line counted (the old way) does not add up', () => {
    const all = mortgage();
    all.transactions = all.transactions.map((t) => ({
      ...t,
      outsideBalance: false,
    }));
    expect(assemble([all]).verification.verification).toBe('MISMATCH');
  });

  it('keeps a flagged row a bank statement needs to reconcile', () => {
    const bank = page({
      accountKind: 'BANK',
      stated: { ...page({}).stated, openingBalance: 100, closingBalance: 70 },
      transactions: [tx('Coffee', -10, 90), tx('Rent', -20, 70, true)],
    });
    const out = assemble([bank]);
    expect(out.verification.verification).toBe('VERIFIED');
    expect(out.transactions).toHaveLength(2);
    expect(out.offBalanceRows).toBeUndefined();
  });
});
