import type { Prisma } from '@prisma/client';
import { doubleEntry } from './ledger.util';

/** Where a bank-feed transaction sits in the books. */
export interface FeedPlace {
  externalId: string;
  statementId: number;
  /** The statement's account folder — the bank side of the entry. */
  accountName: string;
  position: number;
  postingDate: Date | null;
  pendingDate: Date | null;
  description: string;
}

/**
 * step12 (2026-12-23, request #48): a row already in the books takes the place of the SAME
 * transaction in a bank feed, keeping its name, category, splits, files, own columns and
 * QuickBooks link. `dropId` = the feed's own row for it, which goes (its files move over).
 * Run it in a transaction. An update of the whole row — never a delete in QuickBooks.
 */
export async function takeOverRow(
  tx: Prisma.TransactionClient,
  keepId: number,
  place: FeedPlace,
  options: {
    dropId?: number;
    data?: Prisma.BankTransactionUncheckedUpdateInput;
  } = {},
): Promise<void> {
  const keep = await tx.bankTransaction.findUniqueOrThrow({
    where: { id: keepId },
    select: {
      amount: true,
      offsetAccount: true,
      splits: { select: { id: true, amount: true, offsetAccount: true } },
    },
  });
  if (options.dropId) {
    await tx.transactionAttachment.updateMany({
      where: { transactionId: options.dropId },
      data: { transactionId: keepId },
    });
    await tx.bankTransaction.delete({ where: { id: options.dropId } });
  }
  const { accountName, externalId, description, ...at } = place;
  await tx.bankTransaction.update({
    where: { id: keepId },
    data: {
      ...at,
      externalId,
      description: description.slice(0, 512),
      ...doubleEntry(Number(keep.amount), accountName, keep.offsetAccount),
      ...options.data,
    },
  });
  for (const s of keep.splits)
    await tx.bankTransaction.update({
      where: { id: s.id },
      data: {
        ...at,
        // A split has its parent's side, whatever its own amount.
        ...doubleEntry(Number(keep.amount), accountName, s.offsetAccount),
      },
    });
}
