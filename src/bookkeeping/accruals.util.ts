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
 */
export function entryFor(
  amount: number,
  bankAccount: string,
  offsetAccount: string,
  accrualType?: AccrualType | null,
): { debitAccount: string; creditAccount: string } {
  return isRecordOnly(accrualType)
    ? { debitAccount: bankAccount, creditAccount: bankAccount }
    : doubleEntry(amount, bankAccount, offsetAccount);
}

/** Prisma `where` for rows that post (bank rows, invoices, bills). */
export const POSTS_WHERE = {
  OR: [{ accrualType: null }, { accrualType: { notIn: RECORD_ONLY } }],
};
