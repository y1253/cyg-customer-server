interface LiveLine {
    Id?: string;
    Amount?: number;
    DetailType?: string;
    LinkedTxn?: unknown[];
}
export type LiveDeposit = Record<string, unknown> & {
    Line?: LiveLine[];
    CashBack?: unknown;
};
export declare const DEPOSIT_UPDATES_HELD = "Changes to deposits already in QuickBooks are on hold \u2014 change this one in QuickBooks.";
export declare const depositUpdatesOn: () => boolean;
export declare function depositProblem(live: LiveDeposit): string | null;
export declare function depositUpdate(live: LiveDeposit, body: Record<string, unknown>): {
    body: Record<string, unknown>;
    full: boolean;
};
export {};
