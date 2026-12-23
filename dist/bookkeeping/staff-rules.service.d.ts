import { PrismaService } from '../prisma/prisma.service';
import { CustomerAccountsService, type AccountView } from './customer-accounts.service';
import { CustomColumnsService, type CustomColumnView, type CustomNameAnswerView } from './custom-columns.service';
import { NameMemoryService } from './name-memory.service';
import { NamesQueryService, type NamesPage } from './names-query.service';
import { ProductMemoryService } from './product-memory.service';
import type { ProductView } from './product-memory.util';
import { type BookScope } from './scope';
import { TaxService, type NameGroupView, type NamesView, type TaxSettingsView } from './tax.service';
import { QuickBooksSyncService, type QboRenameResult } from '../quickbooks-sync/quickbooks-sync.service';
import { type PayeeFilter, type PayeeRow } from './payees.util';
export interface StaffNameRuleView {
    id: number;
    matchType: 'NAME' | 'DESCRIPTION' | 'CONTAINS';
    matchKey: string;
    example: string | null;
    name: string | null;
    category: string | null;
    effectiveCategory: string | null;
    rows: number;
    updatedAt: string;
}
export interface StaffItemRuleView {
    id: number;
    itemKey: string;
    category: string;
    name: string | null;
    updatedAt: string;
}
export interface StaffRulesView {
    quickbooks?: QboRenameResult;
    descriptions: StaffNameRuleView[];
    names: StaffNameRuleView[];
    items: StaffItemRuleView[];
    products?: ProductView[];
    categories: AccountView[];
}
export interface StaffNamesPage extends NamesPage {
    staffHead?: {
        tax: TaxSettingsView;
        columns: CustomColumnView[];
        nameAnswers: CustomNameAnswerView[];
        count: number;
        orphanRuleIds: number[];
    };
}
export interface StaffPayeesPage {
    rows: PayeeRow[];
    nextOffset: number | null;
    total: number;
    subDescriptions: NamesView['subDescriptions'];
    subContains: NamesView['subContains'];
    head?: {
        connected: boolean;
        reason: string | null;
        counts: Record<string, number>;
        groups: NameGroupView[];
        tax: TaxSettingsView;
        columns: CustomColumnView[];
        nameAnswers: CustomNameAnswerView[];
    };
}
export interface StaffItemsPage {
    products: ProductView[];
    nextOffset: number | null;
    total: number;
    count?: number;
    orphanItemRules?: StaffItemRuleView[];
}
export declare class StaffRulesService {
    private readonly prisma;
    private readonly accounts;
    private readonly nameMemory;
    private readonly productMemory;
    private readonly namesQuery;
    private readonly tax;
    private readonly columns;
    private readonly qbo;
    constructor(prisma: PrismaService, accounts: CustomerAccountsService, nameMemory: NameMemoryService, productMemory: ProductMemoryService, namesQuery: NamesQueryService, tax: TaxService, columns: CustomColumnsService, qbo: QuickBooksSyncService);
    adoptPayee(scope: BookScope, qboId: string): Promise<{
        name: string;
    }>;
    separatePayee(scope: BookScope, qboId: string, history: 'ALL' | 'NEW'): Promise<{
        names: string[];
        moved: number;
        locked: number;
    }>;
    private readPayees;
    payeesPage(scope: BookScope, q: string, filter: PayeeFilter, offset: number, limit: number): Promise<StaffPayeesPage>;
    namesPage(scope: BookScope, q: string, offset: number, limit: number): Promise<StaffNamesPage>;
    itemsPage(scope: BookScope, q: string, offset: number, limit: number): Promise<StaffItemsPage>;
    view(scope: BookScope): Promise<StaffRulesView>;
}
