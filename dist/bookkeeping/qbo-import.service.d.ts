import { PrismaService } from '../prisma/prisma.service';
import { CustomColumnsService, type QboColumnKind } from './custom-columns.service';
import { CustomerAccountsService } from './customer-accounts.service';
import { NameMemoryService } from './name-memory.service';
import { type ImportAnalysis } from './qbo-import.util';
import { type BookScope } from './scope';
import { SubNamesService } from './sub-names.service';
import { TaxService, type NameField } from './tax.service';
export interface ImportPlan {
    categories: Array<{
        name: string;
        type: string | null;
    }>;
    names: Array<{
        payee: string;
        aliases: string[];
        category: string | null;
        split: Array<{
            key: string;
            category: string;
        }> | null;
        splitCategories: string[];
    }>;
    descriptions: Array<{
        key: string;
        payee: string;
        category: string | null;
    }>;
    columns: Array<{
        kind: QboColumnKind;
        ref: string | null;
        name: string;
        options: string[];
    }>;
    defaults: Array<{
        payee: string;
        category: string | null;
        kind: QboColumnKind;
        ref: string | null;
        value: string;
    }>;
    cells: Array<{
        transactionId: number;
        kind: QboColumnKind;
        ref: string | null;
        value: string;
    }>;
    splitRules: Array<{
        name: string;
        rates: Array<{
            kind: 'SALES' | 'PURCHASE';
            rate: number;
        }>;
    }>;
    splitGroups: Array<{
        name: string;
        rules: string[];
    }>;
    namePicks: Array<{
        payee: string;
        category: string | null;
        group: string | null;
        rule: string | null;
        alone: boolean;
    }>;
    profiles: Array<{
        payee: string;
        qboId: string;
        qboType: 'Vendor' | 'Customer' | 'Employee';
        fields: NameField[];
    }>;
}
export interface ImportResult {
    rules: number;
    categoriesCreated: string[];
    subNames: number;
    errors: string[];
    columns: number;
    defaults: number;
    cells: number;
    splitRules: number;
    namePicks: number;
    profiles: number;
}
export declare function withoutOwnPayees(plan: ImportPlan, own: ReadonlySet<string>): ImportPlan;
export declare class QboImportService {
    private readonly prisma;
    private readonly accounts;
    private readonly names;
    private readonly columns;
    private readonly tax;
    private readonly subNames;
    private readonly logger;
    constructor(prisma: PrismaService, accounts: CustomerAccountsService, names: NameMemoryService, columns: CustomColumnsService, tax: TaxService, subNames: SubNamesService);
    analyze(scope: BookScope, input: {
        since?: unknown;
        txns?: unknown;
    }): Promise<ImportAnalysis>;
    private withSplits;
    private rowsSince;
    private ownPayees;
    private rules;
    apply(scope: BookScope, raw: unknown): Promise<ImportResult>;
    private applyProfiles;
    private applyTax;
    private bookHasName;
    private subNamesOf;
    adoptQboSpellings(scope: BookScope, names: readonly string[], errors: string[]): Promise<number>;
    categories(scope: BookScope, list: ImportPlan['categories'], errors: string[]): Promise<{
        map: Map<string, string>;
        created: string[];
    }>;
}
export declare function cleanPlan(raw: unknown): ImportPlan;
export declare function usableFields(fields: readonly NameField[]): NameField[];
export declare function fillMissing(own: readonly NameField[], theirs: readonly NameField[]): NameField[];
