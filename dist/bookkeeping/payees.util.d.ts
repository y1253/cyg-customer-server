import type { QboPayee } from '../quickbooks-sync/qbo-relink.util';
import type { SubNameView } from './sub-names.service';
import type { NameView, NamesView } from './tax.service';
import { type NamesQuery } from './names-query.util';
export type PayeeType = QboPayee['type'];
export type PayeeEntry = {
    kind: 'name';
    name: NameView;
} | {
    kind: 'sub';
    sub: FlatSubName;
};
export type FlatSubName = Omit<SubNameView, 'parent'>;
export interface PayeeRow {
    key: string;
    displayName: string;
    type: PayeeType;
    qboId: string;
    empty: boolean;
    mix: boolean;
    entries: PayeeEntry[];
    wrapper?: string;
    categories: string[];
    rows: number;
    total: number;
}
export interface StoredLink {
    qboId: string | null;
    splitKey?: string;
}
export type PayeeFilter = 'ALL' | PayeeType;
export declare function buildPayeeRows(input: {
    payees: readonly QboPayee[];
    names: readonly NameView[];
    subs: readonly SubNameView[];
    nameLinks: ReadonlyMap<string, StoredLink>;
    subLinks: ReadonlyMap<number, StoredLink>;
}): PayeeRow[];
export declare function rowOf(p: QboPayee, entries: PayeeEntry[]): PayeeRow;
export declare function payeeMatches(row: PayeeRow, view: Pick<NamesView, 'subDescriptions'>, query: Pick<NamesQuery, 'q' | 'hits'>): boolean;
export declare const payeeFilterOf: (row: PayeeRow) => PayeeFilter;
export declare function payeeCounts(rows: readonly PayeeRow[]): Record<string, number>;
export declare function parsePayeeFilter(raw: unknown): PayeeFilter;
