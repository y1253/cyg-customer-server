import { AccrualType } from '@prisma/client';
import { doubleEntry } from './ledger.util';

/**
 * step8 (2026-12-17): accruals — money owed that has not gone through the bank yet, added by
 * hand on the ledger. Each is a `BankTransaction` whose "bank" side is the other party's
 * receivable (INVOICE / ESTIMATE, money coming in, +) or payable (BILL / PURCHASE_ORDER, money
 * going out, −). An ESTIMATE or PURCHASE_ORDER is on record only: BOTH sides are the
 * receivable / payable and every total skips it; `offsetAccount` keeps its category to show.
 */

/** The types that never post: no balance sheet, no income statement, no totals. */
export const RECORD_ONLY: AccrualType[] = [
  AccrualType.ESTIMATE,
  AccrualType.PURCHASE_ORDER,
];

export const isRecordOnly = (t: AccrualType | null | undefined): boolean =>
  !!t && RECORD_ONLY.includes(t);

/** Money coming in (+): an invoice or an estimate. */
export const isIncoming = (t: AccrualType): boolean =>
  t === AccrualType.INVOICE || t === AccrualType.ESTIMATE;

/** "Acme - Receivable" / "Acme - Payable" — the account that stands where the bank would. */
export function accrualAccount(type: AccrualType, party: string): string {
  return `${party.trim()} - ${isIncoming(type) ? 'Receivable' : 'Payable'}`;
}

/** The signed amount of an accrual of a positive `amount`. */
export function accrualAmount(type: AccrualType, amount: number): number {
  const abs = Math.abs(amount);
  return isIncoming(type) ? abs : -abs;
}

/**
 * The sides of a row, the one rule every recompute goes through: `doubleEntry` for a bank row,
 * an invoice or a bill; the account on both sides for an estimate / purchase order.
 * step8 (2026-12-18): an invoice / bill takes its side from its TYPE, not the amount's sign — a
 * new accrual starts at $0.00 and a $0 bill must still credit the payable.
 */
export function entryFor(
  amount: number,
  bankAccount: string,
  offsetAccount: string,
  accrualType?: AccrualType | null,
): { debitAccount: string; creditAccount: string } {
  if (isRecordOnly(accrualType)) {
    return { debitAccount: bankAccount, creditAccount: bankAccount };
  }
  const sign = accrualType ? (isIncoming(accrualType) ? 1 : -1) : amount;
  return doubleEntry(sign, bankAccount, offsetAccount);
}

/**
 * Which side holds the bank (or the receivable / payable): credit for money out, debit for money
 * in. step8 (2026-12-18): an accrual's direction is its TYPE — a $0.00 bill still has its payable
 * on the credit side, where the amount's sign would say debit.
 */
export function bankSideOf(
  amount: number,
  debitAccount: string,
  creditAccount: string,
  accrualType?: AccrualType | null,
): string {
  const out = accrualType ? !isIncoming(accrualType) : amount < 0;
  return out ? creditAccount : debitAccount;
}

/**
 * step8 (2026-12-18): an accrual's lines may add up to more than it — the invoice is built from
 * its lines, so its total grows to them (never shrinks by itself). The new signed total, or null
 * when the lines still fit.
 */
export function grownTotal(
  type: AccrualType,
  amount: number,
  lines: number[],
): number | null {
  const sum =
    Math.round(lines.reduce((s, l) => s + Math.abs(l), 0) * 100) / 100;
  return sum > Math.abs(amount) ? accrualAmount(type, sum) : null;
}

/** Prisma `where` for rows that post (bank rows, invoices, bills). */
export const POSTS_WHERE = {
  OR: [{ accrualType: null }, { accrualType: { notIn: RECORD_ONLY } }],
};
