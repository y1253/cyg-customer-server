export interface PullLine {
    accountId: string | null;
    category: string;
    categoryType: string | null;
    cents: number;
    sourceCategory?: string;
}
export interface PullPayee {
    id: string;
    type: 'Vendor' | 'Customer' | 'Employee';
    name: string;
}
export interface PullTxn {
    qboId: string;
    type: 'Purchase' | 'Deposit';
    date: string;
    cents: number;
    bankAccountId: string | null;
    bankAccountName: string | null;
    bankKind: 'BANK' | 'CREDIT_CARD';
    payee: PullPayee | null;
    lines: PullLine[];
    memo: string | null;
    updatedAt: string | null;
    locked: boolean;
}
export declare function cleanPullTxns(input: unknown): PullTxn[];
export declare function lookAlikeKey(name: string): string;
export declare const LOOK_ALIKE_MIN = 12;
export declare function sameBusiness(a: string, b: string): boolean;
export declare function mixBase(name: string): string | null;
export declare function groupLookAlikes(names: readonly string[]): number[][];
export declare function parentNameOf(members: ReadonlyArray<{
    name: string;
    count: number;
}>): string;
export declare function payeeCategories(txns: readonly PullTxn[]): Map<string, {
    payee: PullPayee;
    categories: string[];
    count: number;
}>;
export declare const payeeKey: (p: {
    type: string;
    id: string;
}) => string;
export declare function changedInQbo(updatedAt: string | null, syncedAt: Date | null): boolean;
export declare function receivableRefile(t: PullTxn, rowCategory: string | null, ours: (category: string) => string): boolean;
export declare function monthBounds(date: string): {
    start: string;
    end: string;
};
export declare const monthLabel: (date: string) => string;
