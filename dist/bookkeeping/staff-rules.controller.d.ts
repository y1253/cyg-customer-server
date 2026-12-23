import { PrismaService } from '../prisma/prisma.service';
import { QuickBooksSyncService, type QboRenameResult } from '../quickbooks-sync/quickbooks-sync.service';
import { CustomerAccountsService } from './customer-accounts.service';
import { CustomColumnsService, type CustomColumnView, type CustomNameAnswerView } from './custom-columns.service';
import { AddColumnOptionDto, CustomNameAnswerDto } from './dto/custom-column.dto';
import { CreateAccountDto, CreateAgencyDto, NameGroupDto, SplitGroupDto, UpdateAgencyDto, UpdateSplitGroupDto, SetNameAgenciesDto, SetNameFieldsDto, SetNameGroupDto, SetSubNameCategoryDto, SubNameSettingsDto, MergeNamesDto, ResetNameRuleDto, ResetProductRuleDto, SaveNameRuleDto, MergeProductsDto, SaveProductRuleDto } from './dto/agency.dto';
import { NameMemoryService } from './name-memory.service';
import { ProductMemoryService } from './product-memory.service';
import { type StaffNameView } from './merge-names';
import { type StaffBook } from './staff-book.guard';
import { NamesPageDto, PayeesPageDto, SeparatePayeeDto } from './dto/names-page.dto';
import { StaffRulesService, type StaffItemsPage, type StaffNamesPage, type StaffPayeesPage, type StaffRulesView } from './staff-rules.service';
import { SubNamesService, type SubNameView } from './sub-names.service';
import { TaxService, type NamesView, type TaxSettingsView } from './tax.service';
export interface StaffNamesFull {
    quickbooks?: QboRenameResult;
    names: NamesView;
    subNames: SubNameView[];
    tax: TaxSettingsView;
    columns: CustomColumnView[];
    nameAnswers: CustomNameAnswerView[];
}
export declare class StaffRulesController {
    private readonly rules;
    private readonly accounts;
    private readonly nameMemory;
    private readonly productMemory;
    private readonly qbo;
    private readonly tax;
    private readonly subNames;
    private readonly columns;
    private readonly prisma;
    private readonly logger;
    constructor(rules: StaffRulesService, accounts: CustomerAccountsService, nameMemory: NameMemoryService, productMemory: ProductMemoryService, qbo: QuickBooksSyncService, tax: TaxService, subNames: SubNamesService, columns: CustomColumnsService, prisma: PrismaService);
    private full;
    private changed;
    namesFull(_companyId: number, staff: StaffBook): Promise<StaffNamesFull>;
    setNameGroup(_companyId: number, staff: StaffBook, dto: SetNameGroupDto): Promise<StaffNamesFull>;
    setNameFields(_companyId: number, staff: StaffBook, dto: SetNameFieldsDto): Promise<StaffNamesFull>;
    createNameGroup(_companyId: number, staff: StaffBook, dto: NameGroupDto): Promise<StaffNamesFull>;
    setNameAgencies(_companyId: number, staff: StaffBook, dto: SetNameAgenciesDto): Promise<StaffNamesFull>;
    saveDescriptionRule(_companyId: number, staff: StaffBook, dto: SaveNameRuleDto): Promise<StaffNamesFull>;
    resetDescriptionRule(_companyId: number, staff: StaffBook, dto: ResetNameRuleDto): Promise<StaffNamesFull>;
    setSubNameSettings(_companyId: number, id: number, staff: StaffBook, dto: SubNameSettingsDto): Promise<StaffNamesFull>;
    setSubNameCategory(_companyId: number, id: number, staff: StaffBook, dto: SetSubNameCategoryDto): Promise<StaffNamesFull>;
    removeSubName(_companyId: number, id: number, staff: StaffBook): Promise<StaffNamesFull>;
    setNameAnswer(_companyId: number, id: number, staff: StaffBook, dto: CustomNameAnswerDto): Promise<StaffNamesFull>;
    namesPage(_companyId: number, staff: StaffBook, dto: NamesPageDto): Promise<StaffNamesPage>;
    payeesPage(_companyId: number, staff: StaffBook, dto: PayeesPageDto): Promise<StaffPayeesPage>;
    adoptPayee(_companyId: number, qboId: string, staff: StaffBook): Promise<{
        name: string;
    }>;
    separatePayee(_companyId: number, qboId: string, staff: StaffBook, dto: SeparatePayeeDto): Promise<{
        names: string[];
        moved: number;
        locked: number;
    }>;
    itemsPage(_companyId: number, staff: StaffBook, dto: NamesPageDto): Promise<StaffItemsPage>;
    namesList(_companyId: number, staff: StaffBook): Promise<StaffNameView[]>;
    mergeNames(_companyId: number, staff: StaffBook, dto: MergeNamesDto): Promise<StaffNameView[]>;
    view(_companyId: number, staff: StaffBook): Promise<StaffRulesView>;
    saveNameRule(_companyId: number, staff: StaffBook, dto: SaveNameRuleDto): Promise<StaffRulesView>;
    resetNameRule(_companyId: number, staff: StaffBook, dto: ResetNameRuleDto): Promise<StaffRulesView>;
    saveItemRule(_companyId: number, staff: StaffBook, dto: SaveProductRuleDto): Promise<StaffRulesView>;
    mergeItems(_companyId: number, staff: StaffBook, dto: MergeProductsDto): Promise<StaffRulesView>;
    resetItemRule(_companyId: number, staff: StaffBook, dto: ResetProductRuleDto): Promise<StaffRulesView>;
    createAccount(_companyId: number, staff: StaffBook, dto: CreateAccountDto): Promise<{
        name: string;
        type: string;
        inQuickBooks: boolean;
    }>;
    addColumnOption(_companyId: number, columnId: number, staff: StaffBook, dto: AddColumnOptionDto): Promise<{
        id: number;
        label: string;
        inQuickBooks: boolean;
    }>;
    createAgency(_companyId: number, staff: StaffBook, dto: CreateAgencyDto): Promise<StaffNamesFull & {
        createdId: number;
    }>;
    updateAgency(_companyId: number, id: number, staff: StaffBook, dto: UpdateAgencyDto): Promise<StaffNamesFull>;
    removeAgency(_companyId: number, id: number, staff: StaffBook): Promise<StaffNamesFull>;
    createSplitGroup(_companyId: number, staff: StaffBook, dto: SplitGroupDto): Promise<StaffNamesFull & {
        createdId: number;
    }>;
    updateSplitGroup(_companyId: number, id: number, staff: StaffBook, dto: UpdateSplitGroupDto): Promise<StaffNamesFull>;
    removeSplitGroup(_companyId: number, id: number, staff: StaffBook): Promise<StaffNamesFull>;
    private log;
}
