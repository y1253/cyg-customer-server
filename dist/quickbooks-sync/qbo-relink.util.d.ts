export interface QboPayee {
    id: string;
    type: 'Vendor' | 'Customer' | 'Employee';
    name: string;
    fullName?: string;
}
export interface RelinkTarget {
    id: number;
    name: string;
    qboId: string | null;
    qboType: string | null;
}
export interface RelinkChange {
    id: number;
    qboId: string;
    qboType: QboPayee['type'];
    linkedAs: string;
}
export declare const relinkKey: (name: string) => string;
export declare function relinkPlan(targets: readonly RelinkTarget[], payees: readonly QboPayee[]): RelinkChange[];
export interface PayeeRefRow {
    owner: string;
    payeeId: string | null;
    mix: boolean;
}
export declare function refLinkPlan(rows: readonly PayeeRefRow[], payees: readonly QboPayee[], unlinked: ReadonlySet<string>): Map<string, QboPayee>;
export declare function wrapperQboType(subTypes: ReadonlyArray<string | null>): QboPayee['type'] | null;
