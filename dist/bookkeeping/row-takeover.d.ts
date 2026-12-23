import type { Prisma } from '@prisma/client';
export interface FeedPlace {
    externalId: string;
    statementId: number;
    accountName: string;
    position: number;
    postingDate: Date | null;
    pendingDate: Date | null;
    description: string;
}
export declare function takeOverRow(tx: Prisma.TransactionClient, keepId: number, place: FeedPlace, options?: {
    dropId?: number;
    data?: Prisma.BankTransactionUncheckedUpdateInput;
}): Promise<void>;
