import type { Prisma } from '@prisma/client';
type Db = Pick<Prisma.TransactionClient, 'plaidAccount'>;
export declare function earlierConnections(db: Db, account: {
    id: number;
    mask: string | null;
    kind: string;
}, item: {
    bookId: number;
    institutionId: string | null;
}): Promise<Array<{
    id: number;
    qboAccountId: string | null;
}>>;
export {};
