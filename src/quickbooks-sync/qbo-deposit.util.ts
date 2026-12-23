/**
 * step12 (2026-12-23, request #48): how a Deposit is UPDATED in QuickBooks. A Purchase's lines
 * are replaced by the ones sent; a Deposit's are ADDED to when they carry no Id — on company 93
 * that doubled 11 deposits. So the live deposit is read first and our lines take its line Ids.
 */

interface LiveLine {
  Id?: string;
  Amount?: number;
  DetailType?: string;
  LinkedTxn?: unknown[];
}

export type LiveDeposit = Record<string, unknown> & {
  Line?: LiveLine[];
  CashBack?: unknown;
};

/**
 * Deposit updates are held back until the new way is proven on one real deposit: then
 * `QBO_DEPOSIT_UPDATES=on` goes in the customer server's .env. New deposits are not affected.
 */
export const DEPOSIT_UPDATES_HELD =
  'Changes to deposits already in QuickBooks are on hold — change this one in QuickBooks.';
export const depositUpdatesOn = (): boolean =>
  process.env.QBO_DEPOSIT_UPDATES === 'on';

/**
 * Why we must not rewrite this deposit, or null: it holds customer payments (rewriting its lines
 * unlinks them), a fee line taken off, or cash back — parts our books do not keep.
 */
export function depositProblem(live: LiveDeposit): string | null {
  const lines = live.Line ?? [];
  const why = lines.some((l) => l.LinkedTxn?.length)
    ? 'it is linked to customer payments'
    : lines.some((l) => (l.Amount ?? 0) < 0)
      ? 'it has a line taken off its total (a fee)'
      : live.CashBack
        ? 'it has cash back'
        : lines.some(
              (l) => l.DetailType && l.DetailType !== 'DepositLineDetail',
            )
          ? 'it has lines we cannot rebuild'
          : null;
  return why
    ? `This deposit was not changed in QuickBooks because ${why} — change it there.`
    : null;
}

/**
 * The update body: line N of ours takes line N's Id. Fewer lines than QuickBooks has = a FULL
 * update (`full`: the deposit as read with our fields over it), since a sparse one keeps the rest.
 */
export function depositUpdate(
  live: LiveDeposit,
  body: Record<string, unknown>,
): { body: Record<string, unknown>; full: boolean } {
  const theirs = live.Line ?? [];
  const ours = (body.Line as Array<Record<string, unknown>>) ?? [];
  const Line = ours.map((l, i) =>
    theirs[i]?.Id ? { ...l, Id: theirs[i].Id } : l,
  );
  if (ours.length >= theirs.length)
    return { body: { ...body, Line }, full: false };
  const rest: Record<string, unknown> = { ...live };
  // QuickBooks works these out / owns them.
  for (const k of ['MetaData', 'TotalAmt', 'TxnTaxDetail', 'domain', 'sparse'])
    delete rest[k];
  return { body: { ...rest, ...body, Line }, full: true };
}
