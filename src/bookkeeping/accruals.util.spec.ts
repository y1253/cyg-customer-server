import { AccrualType } from '@prisma/client';
import type { TransactionView } from './bookkeeping.service';
import {
  accrualAccount,
  accrualAmount,
  bankSideOf,
  entryFor,
  grownTotal,
  isRecordOnly,
} from './accruals.util';
import { signedLike, splitProblem } from './splits.util';
import { queryLedger } from './ledger-query.util';

describe('accruals (step8, 2026-12-17)', () => {
  it('names the receivable / payable after the other party', () => {
    expect(accrualAccount(AccrualType.INVOICE, ' Acme ')).toBe(
      'Acme - Receivable',
    );
    expect(accrualAccount(AccrualType.ESTIMATE, 'Acme')).toBe(
      'Acme - Receivable',
    );
    expect(accrualAccount(AccrualType.BILL, 'Hydro')).toBe('Hydro - Payable');
    expect(accrualAccount(AccrualType.PURCHASE_ORDER, 'Hydro')).toBe(
      'Hydro - Payable',
    );
  });

  it('signs money in + and money out −', () => {
    expect(accrualAmount(AccrualType.INVOICE, 100)).toBe(100);
    expect(accrualAmount(AccrualType.ESTIMATE, -100)).toBe(100);
    expect(accrualAmount(AccrualType.BILL, 100)).toBe(-100);
    expect(accrualAmount(AccrualType.PURCHASE_ORDER, 100)).toBe(-100);
  });

  it('posts an invoice and a bill like a bank row, the account where the bank would be', () => {
    expect(
      entryFor(100, 'Acme - Receivable', 'Sales', AccrualType.INVOICE),
    ).toEqual({ debitAccount: 'Acme - Receivable', creditAccount: 'Sales' });
    expect(
      entryFor(-50, 'Hydro - Payable', 'Utilities', AccrualType.BILL),
    ).toEqual({ debitAccount: 'Utilities', creditAccount: 'Hydro - Payable' });
    // A bank row is unchanged.
    expect(entryFor(-5, 'TD 1234', 'Bank Fees', null)).toEqual({
      debitAccount: 'Bank Fees',
      creditAccount: 'TD 1234',
    });
  });

  it('keeps an estimate / purchase order (and its splits) on the account on both sides', () => {
    expect(
      entryFor(100, 'Acme - Receivable', 'Sales', AccrualType.ESTIMATE),
    ).toEqual({
      debitAccount: 'Acme - Receivable',
      creditAccount: 'Acme - Receivable',
    });
    expect(
      entryFor(-40, 'Hydro - Payable', 'GST', AccrualType.PURCHASE_ORDER),
    ).toEqual({
      debitAccount: 'Hydro - Payable',
      creditAccount: 'Hydro - Payable',
    });
    expect(isRecordOnly(AccrualType.ESTIMATE)).toBe(true);
    expect(isRecordOnly(AccrualType.INVOICE)).toBe(false);
    expect(isRecordOnly(null)).toBe(false);
  });

  it('lists an estimate in the ledger but leaves it out of the totals', () => {
    const row = (over: Partial<TransactionView>): TransactionView => ({
      key: `t:${over.id}`,
      id: 0,
      statementId: 1,
      pendingDate: null,
      postingDate: '2026-01-10',
      description: 'Invoice - Acme',
      name: 'Acme',
      amount: 100,
      offsetAccount: 'Sales',
      debitAccount: 'Acme - Receivable',
      creditAccount: 'Sales',
      statementLabel: 'Acme - Receivable · Jan 2026',
      ...over,
    });
    const { families, summary } = queryLedger(
      [
        row({ id: 1, accrual: { type: AccrualType.INVOICE } }),
        row({
          id: 2,
          amount: 500,
          creditAccount: 'Acme - Receivable',
          accrual: { type: AccrualType.ESTIMATE },
        }),
      ],
      {},
      { periodEnd: new Map([[1, '2026-01-31']]) },
    );
    expect(
      families
        .flat()
        .map((t) => t.id)
        .sort(),
    ).toEqual([1, 2]);
    expect(summary.net).toBe(100);
    expect(summary.byCategory).toEqual([
      { category: 'Sales', rows: 1, total: 100, homeTotal: 100 },
    ]);
  });

  it('puts a $0.00 invoice / bill on its own side (step8, 2026-12-18)', () => {
    expect(
      entryFor(0, 'Hydro - Payable', 'Utilities', AccrualType.BILL),
    ).toEqual({ debitAccount: 'Utilities', creditAccount: 'Hydro - Payable' });
    expect(
      entryFor(0, 'Acme - Receivable', 'Sales', AccrualType.INVOICE),
    ).toEqual({ debitAccount: 'Acme - Receivable', creditAccount: 'Sales' });
    expect(
      bankSideOf(0, 'Utilities', 'Hydro - Payable', AccrualType.BILL),
    ).toBe('Hydro - Payable');
    expect(bankSideOf(-5, 'Bank Fees', 'TD 1234', null)).toBe('TD 1234');
    expect(signedLike(0, 40, AccrualType.BILL)).toBe(-40);
    expect(signedLike(0, 40, null)).toBe(40);
  });

  it('grows an accrual to its lines, never shrinks it', () => {
    expect(grownTotal(AccrualType.INVOICE, 0, [100, 50])).toBe(150);
    expect(grownTotal(AccrualType.BILL, -100, [60, 70])).toBe(-130);
    expect(grownTotal(AccrualType.INVOICE, 300, [100, 50])).toBeNull();
    // An accrual's lines are never refused for being more, nor its $0.00 for being split.
    expect(splitProblem(0, [100, 50], true)).toBeNull();
    expect(splitProblem(0, [1])).toMatch(/cannot be split/);
    expect(splitProblem(100, [60, 50])).toMatch(/more than/);
  });
});
