export declare const DATE_TOLERANCE_DAYS = 2;
export interface NewRowKey {
    index: number;
    day: string | null;
    cents: number;
    description: string;
}
export interface ExistingRowKey {
    id: number;
    statementId: number;
    day: string | null;
    cents: number;
    description: string;
}
export interface KeptKey {
    day: string | null;
    cents: number;
    description: string;
}
export interface DuplicateMatch {
    index: number;
    matchedTransactionId: number;
    matchedStatementId: number;
}
export declare function findDuplicateRows(rows: readonly NewRowKey[], existing: readonly ExistingRowKey[], kept?: readonly KeptKey[]): DuplicateMatch[];
export declare function matchWindow(rows: readonly NewRowKey[]): {
    from: Date;
    to: Date;
} | null;
export interface StoredDuplicate<Row = Record<string, unknown>> {
    index: number;
    row: Row;
    matchedTransactionId: number;
    matchedStatementId: number;
    kept?: boolean;
}
export declare function storedDuplicates(json: unknown): StoredDuplicate[];
