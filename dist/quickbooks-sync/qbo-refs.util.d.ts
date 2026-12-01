export interface QboPayeeRef {
    name: string | null;
    subNameId: number | null;
    mix: boolean;
    id: string;
    type: 'Vendor' | 'Customer' | 'Employee';
}
export interface QboRowRefs {
    payee: QboPayeeRef | null;
    accounts: Record<string, string>;
    bank?: {
        id: string;
        kind: 'BANK' | 'CREDIT_CARD';
    };
    locked?: boolean;
}
export interface QboPayeeKey {
    name: string | null;
    subNameId: number | null;
    mix: boolean;
}
export declare function parseQboRefs(value: unknown): QboRowRefs;
export declare function reusablePayee(refs: QboRowRefs, key: QboPayeeKey): {
    id: string;
    type: QboPayeeRef['type'];
} | null;
export declare function reusableAccount(refs: QboRowRefs, category: string, live: ReadonlySet<string>): string | null;
export declare function rekeyAccounts(refs: QboRowRefs, from: string, to: string): QboRowRefs | null;
export declare function rekeyPayee(refs: QboRowRefs, now: {
    name: string | null;
    subNameId: number | null;
}): QboRowRefs | null;
