import { type QboPayee } from '../quickbooks-sync/qbo-relink.util';
import type { ProductView } from './product-memory.util';
export declare function filterProducts(products: readonly ProductView[], rawQ: string): ProductView[];
export declare function orphanItemRules<T extends {
    itemKey: string;
    name: string | null;
}>(rules: readonly T[], products: readonly ProductView[], rawQ: string): T[];
export declare function orphanNameRuleIds(rules: ReadonlyArray<{
    id: number;
    matchKey: string;
    name: string | null;
}>, names: ReadonlyArray<{
    name: string;
}>): number[];
export declare function rulesInQuickBooks<T extends {
    matchKey: string;
    name: string | null;
}>(rules: readonly T[], payees: readonly QboPayee[]): T[];
