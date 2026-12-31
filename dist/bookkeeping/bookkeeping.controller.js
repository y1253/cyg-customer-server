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
Object.defineProperty(exports, "__esModule", { value: true });
exports.BookkeepingController = void 0;
const quickbooks_sync_service_1 = require("../quickbooks-sync/quickbooks-sync.service");
const common_1 = require("@nestjs/common");
const platform_express_1 = require("@nestjs/platform-express");
const customer_auth_service_1 = require("../customer-auth/customer-auth.service");
const customer_jwt_guard_1 = require("../customer-auth/customer-jwt.guard");
const prisma_service_1 = require("../prisma/prisma.service");
const book_scope_guard_1 = require("./book-scope.guard");
const books_1 = require("./books");
const merge_names_1 = require("./merge-names");
const scope_1 = require("./scope");
const attachments_service_1 = require("./attachments.service");
const attachment_uploads_1 = require("./attachment-uploads");
const bookkeeping_service_1 = require("./bookkeeping.service");
const customer_accounts_service_1 = require("./customer-accounts.service");
const communications_service_1 = require("./communications.service");
const communications_util_1 = require("./communications.util");
const name_memory_service_1 = require("./name-memory.service");
const accruals_service_1 = require("./accruals.service");
const accrual_dto_1 = require("./dto/accrual.dto");
const accrual_kinds_service_1 = require("./accrual-kinds.service");
const product_memory_service_1 = require("./product-memory.service");
const agency_dto_1 = require("./dto/agency.dto");
const reports_query_dto_1 = require("./dto/reports-query.dto");
const ledger_query_dto_1 = require("./dto/ledger-query.dto");
const ledger_query_service_1 = require("./ledger-query.service");
const names_page_dto_1 = require("./dto/names-page.dto");
const names_query_service_1 = require("./names-query.service");
const retry_attachments_dto_1 = require("./dto/retry-attachments.dto");
const export_service_1 = require("./export.service");
const fx_service_1 = require("./fx.service");
const reports_service_1 = require("./reports.service");
const split_rules_service_1 = require("./split-rules.service");
const splits_service_1 = require("./splits.service");
const sub_names_service_1 = require("./sub-names.service");
const tax_service_1 = require("./tax.service");
const statement_uploads_1 = require("./statement-uploads");
function attachment(filename, inline = false) {
    const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
    return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
let BookkeepingController = class BookkeepingController {
    bookkeeping;
    exporter;
    customers;
    reportsService;
    tax;
    nameMemory;
    accounts;
    splits;
    subNames;
    attachments;
    productMemory;
    fx;
    ledgerQuery;
    namesQuery;
    prisma;
    communications;
    splitRules;
    qbo;
    accruals;
    accrualKinds;
    constructor(bookkeeping, exporter, customers, reportsService, tax, nameMemory, accounts, splits, subNames, attachments, productMemory, fx, ledgerQuery, namesQuery, prisma, communications, splitRules, qbo, accruals, accrualKinds) {
        this.bookkeeping = bookkeeping;
        this.exporter = exporter;
        this.customers = customers;
        this.reportsService = reportsService;
        this.tax = tax;
        this.nameMemory = nameMemory;
        this.accounts = accounts;
        this.splits = splits;
        this.subNames = subNames;
        this.attachments = attachments;
        this.productMemory = productMemory;
        this.fx = fx;
        this.ledgerQuery = ledgerQuery;
        this.namesQuery = namesQuery;
        this.prisma = prisma;
        this.communications = communications;
        this.splitRules = splitRules;
        this.qbo = qbo;
        this.accruals = accruals;
        this.accrualKinds = accrualKinds;
    }
    ownerName(scope) {
        return (0, books_1.bookOwnerName)(this.prisma, scope);
    }
    generate(scope) {
        return this.bookkeeping.generateChecked(scope);
    }
    taxSettings(scope) {
        return this.tax.settings(scope);
    }
    createAgency(scope, dto) {
        return this.tax.createAgency(scope, dto);
    }
    updateAgency(scope, id, dto) {
        return this.tax.updateAgency(scope, id, dto);
    }
    removeAgency(scope, id) {
        return this.tax.removeAgency(scope, id);
    }
    createSplitGroup(scope, dto) {
        return this.tax.createGroup(scope, dto);
    }
    updateSplitGroup(scope, id, dto) {
        return this.tax.updateGroup(scope, id, dto);
    }
    removeSplitGroup(scope, id) {
        return this.tax.removeGroup(scope, id);
    }
    names(scope) {
        return this.tax.names(scope);
    }
    namesPage(scope, dto) {
        const { filter, q, offset, limit } = (0, names_page_dto_1.namesPageOf)(dto);
        return this.namesQuery.page(scope, { filter, q }, offset, limit);
    }
    namesUnrecognized(scope, dto) {
        return this.namesQuery.unrecognized(scope, dto.q);
    }
    searchNames(scope, q) {
        return this.tax.searchDescriptions(scope, String(q ?? '').slice(0, 100));
    }
    async setNameGroup(scope, dto) {
        await this.tax.setNameGroup(scope, dto.name, dto.group ?? null);
        return this.tax.names(scope);
    }
    async setNameFields(scope, dto) {
        await this.tax.setNameFields(scope, dto.name, dto.fields);
        this.qbo.pushProfileSoon(scope, { name: dto.name });
        return this.tax.names(scope);
    }
    async createNameGroup(scope, dto) {
        await this.tax.createNameGroup(scope, dto.name);
        return this.tax.names(scope);
    }
    async renameNameGroup(scope, id, dto) {
        await this.tax.renameNameGroup(scope, id, dto.name);
        return this.tax.names(scope);
    }
    async deleteNameGroup(scope, id) {
        await this.tax.deleteNameGroup(scope, id);
        return this.tax.names(scope);
    }
    setNameAgencies(scope, dto) {
        return this.tax.setNameAgencies(scope, dto.name, dto.agencyIds, dto.alone === true);
    }
    async saveNameRule(scope, dto) {
        const { name, category } = await this.accounts.editValues(scope, dto);
        const pushedAs = dto.matchType === 'NAME' && name
            ? await this.qbo.pushedPayee(scope, dto.matchKey)
            : null;
        await this.nameMemory.saveRule(scope, {
            matchType: dto.matchType,
            matchKey: dto.matchKey,
            name,
            category,
            scope: dto.scope ?? 'ALWAYS',
            replace: dto.replace,
            subNameId: dto.subNameId ?? null,
        });
        if (dto.matchType === 'NAME')
            void this.qbo.renameName(scope, pushedAs, name).catch(() => undefined);
        return this.tax.names(scope);
    }
    async editTransaction(scope, id, dto) {
        const { name, category } = await this.accounts.editValues(scope, dto);
        await this.nameMemory.editTransaction(scope, id, {
            name,
            category,
            scope: dto.scope,
            replace: dto.replace,
        });
    }
    saveSplits(scope, id, dto) {
        return this.splits.save(scope, id, dto.splits);
    }
    createAccrual(scope, dto) {
        return this.accruals.create(scope, dto);
    }
    editAccrual(scope, id, dto) {
        return this.accruals.edit(scope, id, dto);
    }
    deleteAccrual(scope, id) {
        return this.accruals.remove(scope, id);
    }
    accrualKindList(scope) {
        return this.accrualKinds.list(scope);
    }
    createAccrualKind(scope, dto) {
        return this.accrualKinds.create(scope, dto);
    }
    renameAccrualKind(scope, id, dto) {
        return this.accrualKinds.rename(scope, id, dto.name);
    }
    deleteAccrualKind(scope, id) {
        return this.accrualKinds.remove(scope, id);
    }
    duplicateSplit(scope, id, dto) {
        return this.splits.duplicate(scope, id, dto.count ?? 1);
    }
    editSplit(scope, id, dto) {
        return this.splits.edit(scope, id, dto);
    }
    deleteSplit(scope, id) {
        return this.splits.remove(scope, id);
    }
    async applySplitRule(scope, id, dto) {
        if (!dto.agencyId === !dto.groupId)
            throw new common_1.BadRequestException('Pick one split rule or one split group');
        const unit = dto.groupId
            ? { groupId: dto.groupId }
            : { agencyId: dto.agencyId };
        if (dto.scope === 'ONE')
            return this.splitRules.applyOnce(scope, unit, { transactionId: id });
        const row = await this.prisma.bankTransaction.findFirst({
            where: { id, ...(0, scope_1.scopeWhere)(scope) },
            select: { name: true },
        });
        if (!row)
            throw new common_1.NotFoundException('Transaction not found');
        if (!row.name?.trim())
            throw new common_1.BadRequestException('This transaction has no name');
        return this.splitRules.applyOnce(scope, unit, { name: row.name });
    }
    setProduct(scope, id, dto) {
        return this.splits.setProduct(scope, id, dto.itemName);
    }
    async setMemo(scope, id, dto) {
        const memo = await this.bookkeeping.setMemo(scope, id, dto.memo);
        this.qbo.syncSoon(scope.bookId);
        return { memo };
    }
    subNameList(scope) {
        return this.subNames.list(scope);
    }
    setSubNameCategory(scope, id, dto) {
        return this.subNames.setCategory(scope, id, dto.category);
    }
    async setSubNameSettings(scope, id, dto) {
        await this.subNames.setSettings(scope, id, dto);
        if (dto.name !== undefined)
            await this.qbo.renameLinked(scope, { subNameId: id });
        this.qbo.pushProfileSoon(scope, { subNameId: id });
    }
    setSubNameParent(scope, id, dto) {
        return this.subNames.setParent(scope, id, dto.name);
    }
    deleteSubName(scope, id) {
        return this.subNames.remove(scope, id);
    }
    async mergeNames(scope, dto) {
        await (0, merge_names_1.mergeNamesAndQuickBooks)(this.prisma, this.subNames, this.qbo, scope, dto);
        return this.tax.names(scope);
    }
    async resetNameRule(scope, dto) {
        await this.nameMemory.resetRule(scope, dto);
        return this.tax.names(scope);
    }
    products(scope) {
        return this.productMemory.products(scope);
    }
    async saveProductRule(scope, dto) {
        await this.productMemory.saveRule(scope, dto.itemKey, dto.category);
        return this.productMemory.products(scope);
    }
    async mergeProducts(scope, dto) {
        await this.productMemory.mergeItems(scope, dto.from, dto.into);
        this.qbo.syncSoon(scope.bookId);
        return this.productMemory.products(scope);
    }
    async resetProductRule(scope, dto) {
        await this.productMemory.resetRule(scope, dto.itemKey);
        return this.productMemory.products(scope);
    }
    uploadAttachments(scope, files, rawTransactionId, name, rawFolderId) {
        const transactionId = rawTransactionId ? Number(rawTransactionId) : null;
        if (transactionId !== null &&
            (!Number.isInteger(transactionId) || transactionId < 1)) {
            throw new common_1.BadRequestException('transactionId must be a transaction id');
        }
        const folderId = rawFolderId ? Number(rawFolderId) : null;
        if (folderId !== null && (!Number.isInteger(folderId) || folderId < 1)) {
            throw new common_1.BadRequestException('folderId must be a folder id');
        }
        return this.attachments.upload(scope, files, transactionId, {
            name: typeof name === 'string' ? name : null,
            folderId,
        });
    }
    communicationChannels(scope) {
        return this.communications.channels(scope);
    }
    communicationPage(scope, channel, before) {
        if (!(0, communications_util_1.isCommChannel)(channel))
            throw new common_1.NotFoundException();
        const at = before ? new Date(before) : null;
        if (at && Number.isNaN(at.getTime()))
            throw new common_1.BadRequestException('before must be a date');
        return this.communications.page(scope, channel, at);
    }
    intake(scope) {
        return this.attachments.intake(scope);
    }
    listAttachments(scope) {
        return this.attachments.list(scope);
    }
    async attachmentFile(scope, id, res, original, raw) {
        const f = await this.attachments.file(scope, id, original === '1', raw === '1');
        res.set({
            'Content-Type': f.mimeType,
            'Content-Length': String(f.size),
            'Content-Disposition': attachment(f.filename, true),
            'Cache-Control': 'private, no-store',
        });
        return new common_1.StreamableFile(f.stream);
    }
    setAttachmentTransaction(scope, id, dto) {
        return this.attachments.setTransaction(scope, id, dto.transactionId ?? null);
    }
    applyAttachmentItems(scope, id) {
        return this.attachments.applyItems(scope, id);
    }
    retryAttachments(scope, dto) {
        return this.attachments.retryAll(scope, dto.ids);
    }
    retryAttachment(scope, id) {
        return this.attachments.retry(scope, id);
    }
    removeAttachment(scope, id) {
        return this.attachments.remove(scope, id);
    }
    upload(scope, files) {
        return this.bookkeeping.upload(scope, files);
    }
    list(scope) {
        return this.bookkeeping.list(scope);
    }
    transactionPage(scope, dto) {
        const { query, offset, limit } = (0, ledger_query_dto_1.ledgerQueryOf)(dto);
        return this.ledgerQuery.page(scope, query, offset, limit);
    }
    transactionSummary(scope, dto) {
        return this.ledgerQuery.summary(scope, (0, ledger_query_dto_1.ledgerQueryOf)(dto).query);
    }
    transactions(scope, statementIds) {
        const ids = statementIds
            ? statementIds
                .split(',')
                .map((s) => Number(s))
                .filter((n) => Number.isInteger(n) && n > 0)
            : undefined;
        return this.bookkeeping.transactions(scope, ids);
    }
    async file(scope, id, res) {
        const f = await this.bookkeeping.file(scope, id);
        res.set({
            'Content-Type': 'application/pdf',
            'Content-Length': String(f.size),
            'Content-Disposition': attachment(f.filename, true),
            'Cache-Control': 'private, no-store',
        });
        return new common_1.StreamableFile(f.stream);
    }
    moveStatement(scope, id, dto) {
        return this.bookkeeping.moveStatement(scope, id, dto.accountName);
    }
    retryProblems(scope) {
        return this.bookkeeping.retryProblems(scope);
    }
    retry(scope, id) {
        return this.bookkeeping.retry(scope, id);
    }
    keepDuplicate(scope, id, index) {
        return this.bookkeeping.keepDuplicate(scope, id, index);
    }
    remove(scope, id) {
        return this.bookkeeping.remove(scope, id);
    }
    async export(scope, format, res) {
        if (format !== 'xlsx' && format !== 'pdf') {
            throw new common_1.BadRequestException('format must be xlsx or pdf');
        }
        const owner = await this.ownerName(scope);
        const rows = await this.exporter.rowsFor(scope);
        const custom = await this.exporter.customFor(scope);
        const stamp = new Date().toISOString().slice(0, 10);
        const buf = format === 'xlsx'
            ? await this.exporter.excel(rows, owner, custom)
            : await this.exporter.pdf(rows, owner, custom);
        res.set({
            'Content-Type': format === 'xlsx'
                ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : 'application/pdf',
            'Content-Disposition': attachment(`ledger-${stamp}.${format}`),
            'Cache-Control': 'private, no-store',
        });
        return new common_1.StreamableFile(buf);
    }
    reports(scope, q) {
        if (q.from && q.to && q.from > q.to) {
            throw new common_1.BadRequestException('from must be on or before to');
        }
        return this.reportsService.reports(scope, q.from ?? null, q.to ?? null);
    }
    accountList(scope) {
        return this.accounts.list(scope);
    }
    createAccount(scope, dto) {
        return this.accounts.create(scope, dto);
    }
    setAccountType(scope, dto) {
        return this.accounts.setType(scope, dto.account, dto.type);
    }
    mergeAccounts(scope, dto) {
        return this.accounts.mergeAccounts(scope, dto.from, dto.into, dto.name);
    }
    renameAccount(scope, dto) {
        return this.accounts.renameAccount(scope, dto.from, dto.to);
    }
    resetAccountType(scope, dto) {
        return this.accounts.resetType(scope, dto.account);
    }
    setAccountCurrency(scope, dto) {
        return this.accounts.setCurrency(scope, dto.account, dto.currency);
    }
    resetAccountCurrency(scope, dto) {
        return this.accounts.resetCurrency(scope, dto.account);
    }
    async currency(scope) {
        return {
            home: await this.fx.home(scope),
            currencies: this.fx.currencies(),
        };
    }
    async setCurrency(scope, dto) {
        return {
            home: await this.fx.setHome(scope, dto.home),
            currencies: this.fx.currencies(),
        };
    }
};
exports.BookkeepingController = BookkeepingController;
__decorate([
    (0, common_1.Post)('generate'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "generate", null);
__decorate([
    (0, common_1.Get)('tax'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "taxSettings", null);
__decorate([
    (0, common_1.Post)('agencies'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.CreateAgencyDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "createAgency", null);
__decorate([
    (0, common_1.Patch)('agencies/:id'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.UpdateAgencyDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "updateAgency", null);
__decorate([
    (0, common_1.Delete)('agencies/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "removeAgency", null);
__decorate([
    (0, common_1.Post)('split-groups'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.SplitGroupDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "createSplitGroup", null);
__decorate([
    (0, common_1.Patch)('split-groups/:id'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.UpdateSplitGroupDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "updateSplitGroup", null);
__decorate([
    (0, common_1.Delete)('split-groups/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "removeSplitGroup", null);
__decorate([
    (0, common_1.Get)('names'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "names", null);
__decorate([
    (0, common_1.Get)('names/page'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, names_page_dto_1.NamesPageDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "namesPage", null);
__decorate([
    (0, common_1.Get)('names/unrecognized'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, names_page_dto_1.NamesSearchDto]),
    __metadata("design:returntype", void 0)
], BookkeepingController.prototype, "namesUnrecognized", null);
__decorate([
    (0, common_1.Get)('names/search'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Query)('q')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], BookkeepingController.prototype, "searchNames", null);
__decorate([
    (0, common_1.Put)('names/group'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.SetNameGroupDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setNameGroup", null);
__decorate([
    (0, common_1.Put)('names/fields'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.SetNameFieldsDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setNameFields", null);
__decorate([
    (0, common_1.Post)('name-groups'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.NameGroupDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "createNameGroup", null);
__decorate([
    (0, common_1.Patch)('name-groups/:id'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.NameGroupDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "renameNameGroup", null);
__decorate([
    (0, common_1.Delete)('name-groups/:id'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "deleteNameGroup", null);
__decorate([
    (0, common_1.Put)('names/agencies'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.SetNameAgenciesDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setNameAgencies", null);
__decorate([
    (0, common_1.Put)('names/rule'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.SaveNameRuleDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "saveNameRule", null);
__decorate([
    (0, common_1.Patch)('transactions/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.EditTransactionDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "editTransaction", null);
__decorate([
    (0, common_1.Put)('transactions/:id/splits'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.SaveSplitsDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "saveSplits", null);
__decorate([
    (0, common_1.Post)('accruals'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, accrual_dto_1.CreateAccrualDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "createAccrual", null);
__decorate([
    (0, common_1.Patch)('accruals/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, accrual_dto_1.EditAccrualDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "editAccrual", null);
__decorate([
    (0, common_1.Delete)('accruals/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "deleteAccrual", null);
__decorate([
    (0, common_1.Get)('accrual-kinds'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "accrualKindList", null);
__decorate([
    (0, common_1.Post)('accrual-kinds'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, accrual_dto_1.CreateAccrualKindDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "createAccrualKind", null);
__decorate([
    (0, common_1.Patch)('accrual-kinds/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, accrual_dto_1.RenameAccrualKindDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "renameAccrualKind", null);
__decorate([
    (0, common_1.Delete)('accrual-kinds/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "deleteAccrualKind", null);
__decorate([
    (0, common_1.Post)('transactions/:id/splits/duplicate'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, accrual_dto_1.DuplicateSplitDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "duplicateSplit", null);
__decorate([
    (0, common_1.Patch)('transactions/:id/split'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.EditSplitDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "editSplit", null);
__decorate([
    (0, common_1.Delete)('transactions/:id/split'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "deleteSplit", null);
__decorate([
    (0, common_1.Post)('transactions/:id/split-rule'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.ApplySplitRuleDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "applySplitRule", null);
__decorate([
    (0, common_1.Patch)('transactions/:id/product'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.SetProductDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setProduct", null);
__decorate([
    (0, common_1.Patch)('transactions/:id/memo'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.SetMemoDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setMemo", null);
__decorate([
    (0, common_1.Get)('sub-names'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "subNameList", null);
__decorate([
    (0, common_1.Patch)('sub-names/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.SetSubNameCategoryDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setSubNameCategory", null);
__decorate([
    (0, common_1.Patch)('sub-names/:id/settings'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.SubNameSettingsDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setSubNameSettings", null);
__decorate([
    (0, common_1.Patch)('sub-names/:id/parent'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.SetSubNameParentDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setSubNameParent", null);
__decorate([
    (0, common_1.Delete)('sub-names/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "deleteSubName", null);
__decorate([
    (0, common_1.Post)('names/merge'),
    (0, common_1.HttpCode)(200),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.MergeNamesDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "mergeNames", null);
__decorate([
    (0, common_1.Delete)('names/rule'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.ResetNameRuleDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "resetNameRule", null);
__decorate([
    (0, common_1.Get)('products'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "products", null);
__decorate([
    (0, common_1.Put)('products/rule'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.SaveProductRuleDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "saveProductRule", null);
__decorate([
    (0, common_1.Post)('products/merge'),
    (0, common_1.HttpCode)(200),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.MergeProductsDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "mergeProducts", null);
__decorate([
    (0, common_1.Delete)('products/rule'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.ResetProductRuleDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "resetProductRule", null);
__decorate([
    (0, common_1.Post)('attachments'),
    (0, common_1.UseInterceptors)((0, platform_express_1.FilesInterceptor)('files', attachment_uploads_1.MAX_FILES_PER_REQUEST, attachment_uploads_1.ATTACHMENT_UPLOAD_OPTIONS)),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.UploadedFiles)()),
    __param(2, (0, common_1.Body)('transactionId')),
    __param(3, (0, common_1.Body)('name')),
    __param(4, (0, common_1.Body)('folderId')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Array, String, String, String]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "uploadAttachments", null);
__decorate([
    (0, common_1.Get)('communications'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "communicationChannels", null);
__decorate([
    (0, common_1.Get)('communications/:channel'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('channel')),
    __param(2, (0, common_1.Query)('before')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "communicationPage", null);
__decorate([
    (0, common_1.Get)('intake'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "intake", null);
__decorate([
    (0, common_1.Get)('attachments'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "listAttachments", null);
__decorate([
    (0, common_1.Get)('attachments/:id/file'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Res)({ passthrough: true })),
    __param(3, (0, common_1.Query)('original')),
    __param(4, (0, common_1.Query)('raw')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, Object, String, String]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "attachmentFile", null);
__decorate([
    (0, common_1.Patch)('attachments/:id'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.SetAttachmentTransactionDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setAttachmentTransaction", null);
__decorate([
    (0, common_1.Post)('attachments/:id/apply-items'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "applyAttachmentItems", null);
__decorate([
    (0, common_1.Post)('attachments/retry-all'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, retry_attachments_dto_1.RetryAttachmentsDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "retryAttachments", null);
__decorate([
    (0, common_1.Post)('attachments/:id/retry'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "retryAttachment", null);
__decorate([
    (0, common_1.Delete)('attachments/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "removeAttachment", null);
__decorate([
    (0, common_1.Post)('statements'),
    (0, common_1.UseInterceptors)((0, platform_express_1.FilesInterceptor)('files', statement_uploads_1.MAX_FILES_PER_REQUEST, statement_uploads_1.STATEMENT_UPLOAD_OPTIONS)),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.UploadedFiles)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Array]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "upload", null);
__decorate([
    (0, common_1.Get)('statements'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "list", null);
__decorate([
    (0, common_1.Get)('transactions/page'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, ledger_query_dto_1.LedgerQueryDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "transactionPage", null);
__decorate([
    (0, common_1.Get)('transactions/summary'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, ledger_query_dto_1.LedgerQueryDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "transactionSummary", null);
__decorate([
    (0, common_1.Get)('transactions'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Query)('statementIds')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "transactions", null);
__decorate([
    (0, common_1.Get)('statements/:id/file'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Res)({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "file", null);
__decorate([
    (0, common_1.Patch)('statements/:id/account'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, agency_dto_1.MoveStatementDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "moveStatement", null);
__decorate([
    (0, common_1.Post)('statements/retry-problems'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "retryProblems", null);
__decorate([
    (0, common_1.Post)('statements/:id/retry'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "retry", null);
__decorate([
    (0, common_1.Post)('statements/:id/duplicates/:index/keep'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Param)('index', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "keepDuplicate", null);
__decorate([
    (0, common_1.Delete)('statements/:id'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "remove", null);
__decorate([
    (0, common_1.Get)('export'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Query)('format')),
    __param(2, (0, common_1.Res)({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "export", null);
__decorate([
    (0, common_1.Get)('reports'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, reports_query_dto_1.ReportsQueryDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "reports", null);
__decorate([
    (0, common_1.Get)('accounts'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "accountList", null);
__decorate([
    (0, common_1.Post)('accounts'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.CreateAccountDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "createAccount", null);
__decorate([
    (0, common_1.Put)('accounts/type'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.SetAccountTypeDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setAccountType", null);
__decorate([
    (0, common_1.Post)('accounts/merge'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.MergeAccountsDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "mergeAccounts", null);
__decorate([
    (0, common_1.Post)('accounts/rename'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.RenameAccountDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "renameAccount", null);
__decorate([
    (0, common_1.Delete)('accounts/type'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.ResetAccountTypeDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "resetAccountType", null);
__decorate([
    (0, common_1.Put)('accounts/currency'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.SetAccountCurrencyDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setAccountCurrency", null);
__decorate([
    (0, common_1.Delete)('accounts/currency'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.ResetAccountTypeDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "resetAccountCurrency", null);
__decorate([
    (0, common_1.Get)('currency'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "currency", null);
__decorate([
    (0, common_1.Put)('currency'),
    __param(0, (0, book_scope_guard_1.Book)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, agency_dto_1.SetCurrencyDto]),
    __metadata("design:returntype", Promise)
], BookkeepingController.prototype, "setCurrency", null);
exports.BookkeepingController = BookkeepingController = __decorate([
    (0, common_1.Controller)('bookkeeping'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard, book_scope_guard_1.BookScopeGuard),
    __metadata("design:paramtypes", [bookkeeping_service_1.BookkeepingService,
        export_service_1.LedgerExportService,
        customer_auth_service_1.CustomerAuthService,
        reports_service_1.ReportsService,
        tax_service_1.TaxService,
        name_memory_service_1.NameMemoryService,
        customer_accounts_service_1.CustomerAccountsService,
        splits_service_1.SplitsService,
        sub_names_service_1.SubNamesService,
        attachments_service_1.AttachmentsService,
        product_memory_service_1.ProductMemoryService,
        fx_service_1.FxService,
        ledger_query_service_1.LedgerQueryService,
        names_query_service_1.NamesQueryService,
        prisma_service_1.PrismaService,
        communications_service_1.CommunicationsService,
        split_rules_service_1.SplitRulesService,
        quickbooks_sync_service_1.QuickBooksSyncService,
        accruals_service_1.AccrualsService,
        accrual_kinds_service_1.AccrualKindsService])
], BookkeepingController);
//# sourceMappingURL=bookkeeping.controller.js.map