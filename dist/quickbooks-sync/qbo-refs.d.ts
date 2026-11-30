import { Prisma } from '@prisma/client';
type Db = Pick<Prisma.TransactionClient, 'bankTransaction'>;
export declare function rekeyQboAccounts(db: Db, bookId: number, from: string, to: string): Promise<number>;
export declare function pushedRowsOf(db: Db, bookId: number, of: {
    name?: string | null;
    subNameId?: number | null;
}): Promise<number[]>;
export declare function rekeyQboPayees(db: Db, ids: number[]): Promise<number>;
export {};
