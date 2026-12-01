/**
 * step11 part 8 (2026-11-30): statements no file was read for — a bank-feed month (PLAID) and a
 * month of one QuickBooks bank account brought in by "Sync from QuickBooks" (QUICKBOOKS). Never
 * re-read, no balances to check, a generated PDF, and an uploaded statement never gives way to them.
 */
export const FEED_SOURCES = ['PLAID', 'QUICKBOOKS'];

export const isFeedSource = (source: string | null | undefined): boolean =>
  source === 'PLAID' || source === 'QUICKBOOKS';
