/**
 * step11 part 8 (2026-11-30): statements no file was read for — a bank-feed month (PLAID) and a
 * month of one QuickBooks bank account brought in by "Sync from QuickBooks" (QUICKBOOKS). Never
 * re-read, no balances to check, a generated PDF, and an uploaded statement never gives way to them.
 * step8 (2026-12-17): ACCRUAL — the month of one "<party> - Receivable|Payable" account holding
 * the accruals a customer added by hand. A feed source too: nothing to read or check.
 */
export const ACCRUAL_SOURCE = 'ACCRUAL';

export const FEED_SOURCES = ['PLAID', 'QUICKBOOKS', ACCRUAL_SOURCE];

export const isFeedSource = (source: string | null | undefined): boolean =>
  !!source && FEED_SOURCES.includes(source);
