import type { Prisma } from '@prisma/client';

type Db = Pick<Prisma.TransactionClient, 'plaidAccount'>;

/**
 * step12 (2026-12-23, request #48): the DISCONNECTED connections of the same card / bank account
 * in the same book (same bank, last digits and kind), newest first. A bank connected again gets a
 * new `PlaidAccount`; these are what it takes over.
 */
export async function earlierConnections(
  db: Db,
  account: { id: number; mask: string | null; kind: string },
  item: { bookId: number; institutionId: string | null },
): Promise<Array<{ id: number; qboAccountId: string | null }>> {
  if (!account.mask || !item.institutionId) return [];
  return db.plaidAccount.findMany({
    where: {
      id: { not: account.id },
      mask: account.mask,
      kind: account.kind,
      item: {
        bookId: item.bookId,
        institutionId: item.institutionId,
        deletedAt: { not: null },
      },
    },
    select: { id: true, qboAccountId: true },
    orderBy: { id: 'desc' },
  });
}
