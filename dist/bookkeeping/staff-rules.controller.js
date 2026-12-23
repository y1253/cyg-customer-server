"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
var StaffRulesController_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.StaffRulesController = void 0;
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../prisma/prisma.service");
const quickbooks_sync_service_1 = require("../quickbooks-sync/quickbooks-sync.service");
const customer_accounts_service_1 = require("./customer-accounts.service");
const custom_columns_service_1 = require("./custom-columns.service");
const custom_column_dto_1 = require("./dto/custom-column.dto");
const agency_dto_1 = require("./dto/agency.dto");
const name_memory_service_1 = require("./name-memory.service");
const product_memory_service_1 = require("./product-memory.service");
const merge_names_1 = require("./merge-names");
const scope_1 = require("./scope");
const staff_book_guard_1 = require("./staff-book.guard");
const names_page_dto_1 = require("./dto/names-page.dto");
const payees_util_1 = require("./payees.util");
const staff_rules_service_1 = require("./staff-rules.service");
const sub_names_service_1 = require("./sub-names.service");
const tax_service_1 = require("./tax.service");
let StaffRulesController = StaffRulesController_1 = class StaffRulesController {
    rules;
    accounts;
    nameMemory;
    productMemory;
    qbo;
    tax;
    subNames;
    columns;
    prisma;
    logger = new common_1.Logger(StaffRulesController_1.name);
    constructor(rules, accounts, nameMemory, productMemory, qbo, tax, subNames, columns, prisma) {
        this.rules = rules;
        this.accounts = accounts;
        this.nameMemory = nameMemory;
        this.productMemory = productMemory;
        this.qbo = qbo;
        this.tax = tax;
        this.subNames = subNames;
        this.columns = columns;
        this.prisma = prisma;
    }
    async full(staff) {
        const [names, subNames, tax, columns] = await Promise.all([
            this.tax.names(staff.scope),
            this.subNames.list(staff.scope),
            this.tax.settings(staff.scope),
            this.columns.view(staff.scope),
        ]);
        return {
            names,
            subNames,
            tax,
            columns: columns.columns,
            nameAnswers: columns.nameAnswers,
        };
    }
    async changed(staff, what) {
        this.log(staff, what);
        this.qbo.syncSoon(staff.scope.bookId);
        return this.full(staff);
    }
    namesFull(_companyId, staff) {
        return this.full(staff);
    }
    async setNameGroup(_companyId, staff, dto) {
        await this.tax.setNameGroup(staff.scope, dto.name, dto.group ?? null);
        return this.changed(staff, `put "${dto.name}" in group ${dto.group ?? '(its category)'}`);
    }
    async setNameFields(_companyId, staff, dto) {
        await this.tax.setNameFields(staff.scope, dto.name, dto.fields);
        this.qbo.pushProfileSoon(staff.scope, { name: dto.name });
        return this.changed(staff, `saved the profile of "${dto.name}"`);
    }
    async createNameGroup(_companyId, staff, dto) {
        await this.tax.createNameGroup(staff.scope, dto.name);
        return this.changed(staff, `made the name group "${dto.name}"`);
    }
    async setNameAgencies(_companyId, staff, dto) {
        await this.tax.setNameAgencies(staff.scope, dto.name, dto.agencyIds, dto.alone === true);
        return this.changed(staff, `set the split rules of "${dto.name}" to [${dto.agencyIds.join(', ')}]`);
    }
    async saveDescriptionRule(_companyId, staff, dto) {
        const { name, category } = await this.accounts.editValues(staff.scope, dto);
        await this.nameMemory.saveRule(staff.scope, {
            matchType: dto.matchType,
            matchKey: dto.matchKey,
            name,
            category,
            scope: 'ALWAYS',
            replace: dto.replace,
            subNameId: dto.subNameId ?? null,
        });
        return this.changed(staff, `saved ${dto.matchType} rule "${dto.matchKey}" → ${name ?? '—'}`);
    }
    async resetDescriptionRule(_companyId, staff, dto) {
        await this.nameMemory.resetRule(staff.scope, dto);
        return this.changed(staff, `removed ${dto.matchType} rule "${dto.matchKey}"`);
    }
    async setSubNameSettings(_companyId, id, staff, dto) {
        await this.subNames.setSettings(staff.scope, id, dto);
        const quickbooks = dto.name !== undefined
            ? await this.qbo.renameLinked(staff.scope, { subNameId: id })
            : null;
        this.qbo.pushProfileSoon(staff.scope, { subNameId: id });
        return {
            ...(await this.changed(staff, `changed the settings of sub-name #${id}`)),
            ...(quickbooks && { quickbooks }),
        };
    }
    async setSubNameCategory(_companyId, id, staff, dto) {
        await this.subNames.setCategory(staff.scope, id, dto.category);
        return this.changed(staff, `moved sub-name #${id} to category "${dto.category}"`);
    }
    async removeSubName(_companyId, id, staff) {
        await this.subNames.remove(staff.scope, id);
        return this.changed(staff, `removed sub-name #${id}`);
    }
    async setNameAnswer(_companyId, id, staff, dto) {
        await this.columns.setNameAnswer(staff.scope, id, { name: dto.name, subNameId: dto.subNameId }, { value: dto.value ?? null, dropDownId: dto.dropDownId ?? null });
        return this.changed(staff, `set column #${id}'s default for ${dto.name ?? `sub-name #${dto.subNameId}`}`);
    }
    namesPage(_companyId, staff, dto) {
        const { q, offset, limit } = (0, names_page_dto_1.namesPageOf)(dto);
        return this.rules.namesPage(staff.scope, q, offset, limit);
    }
    payeesPage(_companyId, staff, dto) {
        const { q, offset, limit } = (0, names_page_dto_1.namesPageOf)(dto);
        return this.rules.payeesPage(staff.scope, q, (0, payees_util_1.parsePayeeFilter)(dto.type), offset, limit);
    }
    adoptPayee(_companyId, qboId, staff) {
        if (!/^\d{1,20}$/.test(qboId))
            throw new common_1.BadRequestException('Not a QuickBooks id');
        return this.rules.adoptPayee(staff.scope, qboId);
    }
    separatePayee(_companyId, qboId, staff, dto) {
        if (!/^\d{1,20}$/.test(qboId))
            throw new common_1.BadRequestException('Not a QuickBooks id');
        return this.rules.separatePayee(staff.scope, qboId, dto.history);
    }
    itemsPage(_companyId, staff, dto) {
        const { q, offset } = (0, names_page_dto_1.namesPageOf)(dto);
        const limit = Math.min(Math.max(Number(dto.limit ?? 100), 1), 200);
        return this.rules.itemsPage(staff.scope, q, offset, limit);
    }
    namesList(_companyId, staff) {
        return (0, merge_names_1.staffNames)(this.tax, this.subNames, staff.scope);
    }
    async mergeNames(_companyId, staff, dto) {
        await (0, merge_names_1.mergeNamesAndQuickBooks)(this.prisma, this.subNames, this.qbo, staff.scope, dto);
        this.log(staff, `merged ${dto.from ?? `sub-name #${dto.fromSubNameId}`} into ${dto.into ?? `sub-name #${dto.intoSubNameId}`}`);
        return (0, merge_names_1.staffNames)(this.tax, this.subNames, staff.scope);
    }
    view(_companyId, staff) {
        return this.rules.view(staff.scope);
    }
    async saveNameRule(_companyId, staff, dto) {
        const { name, category } = await this.accounts.editValues(staff.scope, dto);
        const pushedAs = dto.matchType === 'NAME' && name
            ? await this.qbo.pushedPayee(staff.scope, dto.matchKey)
            : null;
        await this.nameMemory.saveRule(staff.scope, {
            matchType: dto.matchType,
            matchKey: dto.matchKey,
            name,
            category,
            scope: 'ALWAYS',
            replace: true,
        });
        const quickbooks = dto.matchType === 'NAME'
            ? await this.qbo.renameName(staff.scope, pushedAs, name)
            : null;
        this.qbo.syncSoon(staff.scope.bookId);
        this.log(staff, `saved ${dto.matchType} rule "${dto.matchKey}"`);
        return {
            ...(await this.rules.view(staff.scope)),
            ...(quickbooks && { quickbooks }),
        };
    }
    async resetNameRule(_companyId, staff, dto) {
        await this.nameMemory.resetRule(staff.scope, dto);
        this.qbo.syncSoon(staff.scope.bookId);
        this.log(staff, `removed ${dto.matchType} rule "${dto.matchKey}"`);
        return this.rules.view(staff.scope);
    }
    async saveItemRule(_companyId, staff, dto) {
        await this.productMemory.saveRule(staff.scope, dto.itemKey, dto.category);
        this.log(staff, `saved item rule "${dto.itemKey}"`);
        return this.rules.view(staff.scope);
    }
    async mergeItems(_companyId, staff, dto) {
        await this.productMemory.mergeItems(staff.scope, dto.from, dto.into);
        this.qbo.syncSoon(staff.scope.bookId);
        this.log(staff, `merged item "${dto.from}" into "${dto.into}"`);
        return this.rules.view(staff.scope);
    }
    async resetItemRule(_companyId, staff, dto) {
        await this.productMemory.resetRule(staff.scope, dto.itemKey);
        this.log(staff, `removed item rule "${dto.itemKey}"`);
        return this.rules.view(staff.scope);
    }
    async createAccount(_companyId, staff, dto) {
        const account = await this.accounts.create(staff.scope, dto);
        const inQuickBooks = await this.qbo.ensureAccount(staff.scope, account.name, account.type);
        this.log(staff, `made the ${account.type} category "${account.name}"`);
        return { name: account.name, type: account.type, inQuickBooks };
    }
    async addColumnOption(_companyId, columnId, staff, dto) {
        const option = await this.columns.addOption(staff.scope, columnId, dto.label);
        const inQuickBooks = option.qboKind === 'CLASS'
            ? await this.qbo.ensureClass(staff.scope, option.label)
            : false;
        this.log(staff, `added option "${option.label}" to column #${columnId}`);
        return { id: option.id, label: option.label, inQuickBooks };
    }
    async createAgency(_companyId, staff, dto) {
        const made = await this.tax.createAgency(staff.scope, dto);
        const full = await this.changed(staff, `made the split rule "${made.name}"`);
        return { ...full, createdId: made.id };
    }
    async updateAgency(_companyId, id, staff, dto) {
        await this.tax.updateAgency(staff.scope, id, dto);
        return this.changed(staff, `changed split rule #${id}`);
    }
    async removeAgency(_companyId, id, staff) {
        await this.tax.removeAgency(staff.scope, id);
        return this.changed(staff, `removed split rule #${id}`);
    }
    async createSplitGroup(_companyId, staff, dto) {
        const made = await this.tax.createGroup(staff.scope, dto);
        const full = await this.changed(staff, `made the split group "${made.name}"`);
        return { ...full, createdId: made.id };
    }
    async updateSplitGroup(_companyId, id, staff, dto) {
        await this.tax.updateGroup(staff.scope, id, dto);
        return this.changed(staff, `changed split group #${id}`);
    }
    async removeSplitGroup(_companyId, id, staff) {
        await this.tax.removeGroup(staff.scope, id);
        return this.changed(staff, `removed split group #${id}`);
    }
    log(staff, what) {
        this.logger.log(`staff user #${staff.staffUserId} ${what} for ${(0, scope_1.bookLabel)(staff.scope)}`);
    }
};
exports.StaffRulesController = StaffRulesController;
__decorate([
    (0, common_1.Get)('names-full'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "namesFull", null);
__decorate([
    (0, common_1.Put)('names/group'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.SetNameGroupDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "setNameGroup", null);
__decorate([
    (0, common_1.Put)('names/fields'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.SetNameFieldsDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "setNameFields", null);
__decorate([
    (0, common_1.Post)('name-groups'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.NameGroupDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "createNameGroup", null);
__decorate([
    (0, common_1.Put)('names/agencies'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.SetNameAgenciesDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "setNameAgencies", null);
__decorate([
    (0, common_1.Put)('names/description-rule'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.SaveNameRuleDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "saveDescriptionRule", null);
__decorate([
    (0, common_1.Delete)('names/description-rule'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.ResetNameRuleDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "resetDescriptionRule", null);
__decorate([
    (0, common_1.Patch)('sub-names/:id/settings'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Number, Object, agency_dto_1.SubNameSettingsDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "setSubNameSettings", null);
__decorate([
    (0, common_1.Patch)('sub-names/:id'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Number, Object, agency_dto_1.SetSubNameCategoryDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "setSubNameCategory", null);
__decorate([
    (0, common_1.Delete)('sub-names/:id'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Number, Object]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "removeSubName", null);
__decorate([
    (0, common_1.Put)('custom-columns/:id/names'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Number, Object, custom_column_dto_1.CustomNameAnswerDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "setNameAnswer", null);
__decorate([
    (0, common_1.Get)('names-page'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, names_page_dto_1.NamesPageDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "namesPage", null);
__decorate([
    (0, common_1.Get)('payees-page'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, names_page_dto_1.PayeesPageDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "payeesPage", null);
__decorate([
    (0, common_1.Post)('payees/:qboId/name'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('qboId')),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, String, Object]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "adoptPayee", null);
__decorate([
    (0, common_1.Post)('payees/:qboId/separate'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('qboId')),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, String, Object, names_page_dto_1.SeparatePayeeDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "separatePayee", null);
__decorate([
    (0, common_1.Get)('items-page'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, names_page_dto_1.NamesPageDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "itemsPage", null);
__decorate([
    (0, common_1.Get)('names-list'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "namesList", null);
__decorate([
    (0, common_1.Post)('names/merge'),
    (0, common_1.HttpCode)(200),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.MergeNamesDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "mergeNames", null);
__decorate([
    (0, common_1.Get)(),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "view", null);
__decorate([
    (0, common_1.Put)('names'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.SaveNameRuleDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "saveNameRule", null);
__decorate([
    (0, common_1.Delete)('names'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.ResetNameRuleDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "resetNameRule", null);
__decorate([
    (0, common_1.Put)('items'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.SaveProductRuleDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "saveItemRule", null);
__decorate([
    (0, common_1.Post)('items/merge'),
    (0, common_1.HttpCode)(200),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.MergeProductsDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "mergeItems", null);
__decorate([
    (0, common_1.Delete)('items'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.ResetProductRuleDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "resetItemRule", null);
__decorate([
    (0, common_1.Post)('accounts'),
    (0, common_1.HttpCode)(200),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.CreateAccountDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "createAccount", null);
__decorate([
    (0, common_1.Post)('custom-columns/:columnId/options'),
    (0, common_1.HttpCode)(200),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('columnId', common_1.ParseIntPipe)),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Number, Object, custom_column_dto_1.AddColumnOptionDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "addColumnOption", null);
__decorate([
    (0, common_1.Post)('agencies'),
    (0, common_1.HttpCode)(200),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.CreateAgencyDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "createAgency", null);
__decorate([
    (0, common_1.Patch)('agencies/:id'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Number, Object, agency_dto_1.UpdateAgencyDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "updateAgency", null);
__decorate([
    (0, common_1.Delete)('agencies/:id'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Number, Object]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "removeAgency", null);
__decorate([
    (0, common_1.Post)('split-groups'),
    (0, common_1.HttpCode)(200),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, staff_book_guard_1.Staff)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, agency_dto_1.SplitGroupDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "createSplitGroup", null);
__decorate([
    (0, common_1.Patch)('split-groups/:id'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Number, Object, agency_dto_1.UpdateSplitGroupDto]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "updateSplitGroup", null);
__decorate([
    (0, common_1.Delete)('split-groups/:id'),
    __param(0, (0, common_1.Param)('companyId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, staff_book_guard_1.Staff)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Number, Object]),
    __metadata("design:returntype", Promise)
], StaffRulesController.prototype, "removeSplitGroup", null);
exports.StaffRulesController = StaffRulesController = StaffRulesController_1 = __decorate([
    (0, common_1.Controller)('staff/books/:companyId/rules'),
    (0, common_1.UseGuards)(staff_book_guard_1.StaffBookGuard),
    __metadata("design:paramtypes", [staff_rules_service_1.StaffRulesService,
        customer_accounts_service_1.CustomerAccountsService,
        name_memory_service_1.NameMemoryService,
        product_memory_service_1.ProductMemoryService,
        quickbooks_sync_service_1.QuickBooksSyncService,
        tax_service_1.TaxService,
        sub_names_service_1.SubNamesService,
        custom_columns_service_1.CustomColumnsService,
        prisma_service_1.PrismaService])
], StaffRulesController);
//# sourceMappingURL=staff-rules.controller.js.map