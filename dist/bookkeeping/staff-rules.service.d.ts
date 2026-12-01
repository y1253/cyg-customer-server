import { PrismaService } from '../prisma/prisma.service';
import { CustomerAccountsService, type AccountView } from './customer-accounts.service';
import { CustomColumnsService, type CustomColumnView, type CustomNameAnswerView } from './custom-columns.service';
import { NameMemoryService } from './name-memory.service';
import { NamesQueryService, type NamesPage } from './names-query.service';
import { ProductMemoryService } from './product-memory.service';
import type { ProductView } from './product-memory.util';
import { type BookScope } from './scope';
import { TaxService, type TaxSettingsView } from './tax.service';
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
    constructor(prisma: PrismaService, accounts: CustomerAccountsService, nameMemory: NameMemoryService, productMemory: ProductMemoryService, namesQuery: NamesQueryService, tax: TaxService, columns: CustomColumnsService);
    namesPage(scope: BookScope, q: string, offset: number, limit: number): Promise<StaffNamesPage>;
    itemsPage(scope: BookScope, q: string, offset: number, limit: number): Promise<StaffItemsPage>;
    view(scope: BookScope): Promise<StaffRulesView>;
}
