export interface QboPayee {
    id: string;
    type: 'Vendor' | 'Customer' | 'Employee';
    name: string;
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
