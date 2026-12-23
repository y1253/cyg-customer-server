export interface AdoptTxn {
    date: string;
    cents: number;
    description: string;
}
export declare const ADOPT_DAYS = 3;
export declare function adoptMatches<R extends AdoptTxn & {
    id: number;
}, T extends AdoptTxn & {
    id: string;
}>(rows: readonly R[], txns: readonly T[]): Array<{
    row: R;
    txn: T;
}>;
