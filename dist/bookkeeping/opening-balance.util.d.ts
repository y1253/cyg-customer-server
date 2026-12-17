export interface OpeningStatement {
    id: number;
    bridgeOnly?: boolean;
    accountName: string | null;
    accountKind?: string | null;
    openingBalance: number | null;
    closingBalance: number | null;
    periodStart: Date | null;
    periodEnd?: Date | null;
    net: number;
}
export interface OpeningRow {
    statementId: number;
    bankAccount: string;
    amount: number;
    postingDate: Date | null;
    description: string;
    offsetAccount: string;
    debitAccount: string;
    creditAccount: string;
    periodEnd: Date | null;
    reason?: StartReason;
    silent?: true;
    derived?: StartDerived;
}
export type StartDerived = 'CLOSING' | 'ZERO';
export type StartReason = {
    kind: 'MISSING';
    previousStatementId: number;
    from: string;
    to: string | null;
    previousClosing?: number | null;
    opening?: number | null;
} | {
    kind: 'MISMATCH';
    previousStatementId: number;
    previousEnd: string | null;
    previousClosing: number | null;
    opening: number;
} | {
    kind: 'REVIEW';
    previousStatementId: number;
    previousEnd: string | null;
};
export declare const STARTING_BALANCE = "Starting balance";
export declare function openingRows(statements: OpeningStatement[] & {
    bridges?: OpeningStatement[];
}, bridges?: OpeningStatement[]): OpeningRow[];
export declare function openingChain(statements: OpeningStatement[] & {
    bridges?: OpeningStatement[];
}, bridges?: OpeningStatement[]): OpeningRow[];
export interface StartingBalance {
    statementId: number;
    date: string | null;
    amount: number;
    derived?: StartDerived;
    reason?: StartReason;
}
export declare function startsByAccount(rows: OpeningRow[]): Map<string, StartingBalance[]>;
export declare const CREDIT_CARD = "CREDIT_CARD";
export declare const isCreditCard: (kind: string | null | undefined) => boolean;
export declare const RECEIVABLE = "RECEIVABLE";
export declare const PAYABLE = "PAYABLE";
export declare const isAccrualKind: (kind: string | null | undefined) => boolean;
export declare function endingsOf(s: OpeningStatement, openings?: number[]): number[];
export declare const num: (d: {
    toString(): string;
} | null) => number | null;
export declare const OPENING_STATEMENT_SELECT: {
    readonly id: true;
    readonly accountName: true;
    readonly accountKind: true;
    readonly currency: true;
    readonly bankName: true;
    readonly filename: true;
    readonly openingBalance: true;
    readonly closingBalance: true;
    readonly periodStart: true;
    readonly periodEnd: true;
};
export declare const OPENING_POSITION = -1;
export declare function ledgerOrder(a: {
    postingDate: Date | null;
    statementId: number;
    position: number;
}, b: {
    postingDate: Date | null;
    statementId: number;
    position: number;
}): number;
