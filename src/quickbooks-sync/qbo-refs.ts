import { Prisma } from '@prisma/client';
import { parseQboRefs, rekeyAccounts, rekeyPayee } from './qbo-refs.util';

/** A Prisma client or a transaction client. */
type Db = Pick<Prisma.TransactionClient, 'bankTransaction'>;

/**
 * step11 part 7: a category renamed / merged in our books (`mergeAccounts`, `renameAccount`,
 * the import's `adoptQboSpellings`): every pushed row that sent `from` keeps its QuickBooks
 * account under `to`, so QuickBooks does not move. Call it in the merge's transaction.
 */
export async function rekeyQboAccounts(
  db: Db,
  bookId: number,
  from: string,
  to: string,
): Promise<number> {
  if (!from || !to || from === to) return 0;
  const rows = await db.bankTransaction.findMany({
    where: { bookId, splitOfId: null, qboRefs: { not: Prisma.DbNull } },
    select: { id: true, qboRefs: true },
  });
  let changed = 0;
  for (const r of rows) {
    const next = rekeyAccounts(parseQboRefs(r.qboRefs), from, to);
    if (!next) continue;
    await db.bankTransaction.update({
      where: { id: r.id },
      data: { qboRefs: next as unknown as Prisma.InputJsonValue },
    });
    changed++;
  }
  return changed;
}

/** The pushed rows (with a payee kept) of these names / sub-names — read BEFORE a merge. */
export async function pushedRowsOf(
  db: Db,
  bookId: number,
  of: { name?: string | null; subNameId?: number | null },
): Promise<number[]> {
  const or: Prisma.BankTransactionWhereInput[] = [];
  if (of.name)
    or.push({ name: of.name }, { splits: { some: { name: of.name } } });
  if (of.subNameId)
    or.push(
      { subNameId: of.subNameId },
      { splits: { some: { subNameId: of.subNameId } } },
    );
  if (!or.length) return [];
  const rows = await db.bankTransaction.findMany({
    where: {
      bookId,
      splitOfId: null,
      qboRefs: { not: Prisma.DbNull },
      OR: or,
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/**
 * step11 part 7: after a name / sub-name merge, the rows it moved keep their QuickBooks payee
 * under the name / sub-name they carry now (QuickBooks is never merged — user's rule).
 */
export async function rekeyQboPayees(db: Db, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const rows = await db.bankTransaction.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, subNameId: true, qboRefs: true },
  });
  let changed = 0;
  for (const r of rows) {
    const next = rekeyPayee(parseQboRefs(r.qboRefs), r);
    if (!next) continue;
    await db.bankTransaction.update({
      where: { id: r.id },
      data: { qboRefs: next as unknown as Prisma.InputJsonValue },
    });
    changed++;
  }
  return changed;
}
