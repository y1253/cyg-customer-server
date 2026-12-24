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
Object.defineProperty(exports, "__esModule", { value: true });
exports.StaffRulesService = void 0;
const common_1 = require("@nestjs/common");
const qbo_group_lock_1 = require("./qbo-group-lock");
const prisma_service_1 = require("../prisma/prisma.service");
const customer_accounts_service_1 = require("./customer-accounts.service");
const custom_columns_service_1 = require("./custom-columns.service");
const name_memory_service_1 = require("./name-memory.service");
const names_query_service_1 = require("./names-query.service");
const names_query_util_1 = require("./names-query.util");
const product_memory_service_1 = require("./product-memory.service");
const name_memory_util_1 = require("./name-memory.util");
const scope_1 = require("./scope");
const staff_rules_pages_util_1 = require("./staff-rules-pages.util");
const tax_service_1 = require("./tax.service");
const quickbooks_sync_service_1 = require("../quickbooks-sync/quickbooks-sync.service");
const tax_util_1 = require("./tax.util");
const payees_util_1 = require("./payees.util");
let StaffRulesService = class StaffRulesService {
    prisma;
    accounts;
    nameMemory;
    productMemory;
    namesQuery;
    tax;
    columns;
    qbo;
    constructor(prisma, accounts, nameMemory, productMemory, namesQuery, tax, columns, qbo) {
        this.prisma = prisma;
        this.accounts = accounts;
        this.nameMemory = nameMemory;
        this.productMemory = productMemory;
        this.namesQuery = namesQuery;
        this.tax = tax;
        this.columns = columns;
        this.qbo = qbo;
    }
    async adoptPayee(scope, qboId) {
        if (!scope.companyId)
            throw new common_1.BadRequestException('This book has no company.');
        const payee = (await this.qbo.livePayees(scope.companyId)).find((p) => p.id === qboId);
        if (!payee)
            throw new common_1.NotFoundException('QuickBooks has no such payee.');
        if (/-mix\s*$/i.test(payee.name))
            throw new common_1.BadRequestException(`${payee.name} is a QuickBooks payee for transactions split into several categories — edit its name instead.`);
        const linked = (await this.prisma.ledgerName.findFirst({
            where: { bookId: scope.bookId, qboId },
            select: { name: true },
        })) ??
            (await this.prisma.subName.findFirst({
                where: { bookId: scope.bookId, qboId },
                select: { name: true },
            }));
        if (linked)
            return { name: linked.name };
        const name = await this.tax.addName(scope, payee.name, null);
        const group = await (0, qbo_group_lock_1.groupForQboType)(this.prisma, scope, payee.type);
        await this.prisma.ledgerName.updateMany({
            where: { ...(0, scope_1.scopeWhere)(scope), name },
            data: {
                qboId: payee.id,
                qboType: payee.type,
                qboLinkedAs: payee.name,
                group,
            },
        });
        return { name };
    }
    async separatePayee(scope, qboId, history) {
        const read = await this.readPayees(scope.companyId);
        if (!read.payees)
            throw new common_1.BadRequestException(read.reason);
        const payee = read.payees.find((p) => p.id === qboId);
        if (!payee)
            throw new common_1.NotFoundException('QuickBooks has no such payee');
        if (/-mix\s*$/i.test(payee.name))
            throw new common_1.BadRequestException(`${payee.name} is for transactions split into several categories — it cannot be separated.`);
        const file = await this.prisma.quickBooksAccount.findUnique({
            where: { companyId: scope.companyId },
            select: { updateQuickbooks: true, transferOn: true },
        });
        if (!file?.updateQuickbooks || file.transferOn)
            throw new common_1.BadRequestException('Turn on sending to QuickBooks first — the new names are made there.');
        const subs = await this.prisma.subName.findMany({
            where: { bookId: scope.bookId, qboId, splitKey: '' },
            select: { id: true, name: true },
            orderBy: { id: 'asc' },
        });
        if (subs.length < 2)
            throw new common_1.BadRequestException(`${payee.name} has one category here — there is nothing to separate.`);
        try {
            return await this.qbo.separatePayee(scope, payee, subs, history);
        }
        catch (err) {
            throw new common_1.BadRequestException(`QuickBooks did not make the new names: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    async readPayees(companyId) {
        const no = (reason) => ({ payees: null, reason });
        if (!companyId)
            return no('This book has no company.');
        const file = await this.prisma.quickBooksAccount.findUnique({
            where: { companyId },
            select: { lastError: true, transferOn: true },
        });
        if (!file || file.transferOn)
            return no('QuickBooks is not connected.');
        if (file.lastError)
            return no('QuickBooks needs to be reconnected.');
        try {
            return { payees: await this.qbo.livePayees(companyId) };
        }
        catch (err) {
            return no(`QuickBooks could not be read: ${String(err)}`);
        }
    }
    async payeesPage(scope, q, filter, offset, limit) {
        const empty = (reason) => ({
            rows: [],
            nextOffset: null,
            total: 0,
            subDescriptions: {},
            subContains: {},
            ...(offset === 0 && {
                head: {
                    connected: false,
                    reason,
                    counts: {},
                    groups: [],
                    tax: null,
                    columns: [],
                    nameAnswers: [],
                },
            }),
        });
        if (!scope.companyId)
            return empty('This book has no company.');
        const read = await this.readPayees(scope.companyId);
        if (!read.payees)
            return empty(read.reason);
        const { payees } = read;
        const [loaded, names, subs] = await Promise.all([
            this.namesQuery.load(scope, q),
            this.prisma.ledgerName.findMany({
                where: { bookId: scope.bookId },
                select: { name: true, qboId: true },
            }),
            this.prisma.subName.findMany({
                where: { bookId: scope.bookId },
                select: { id: true, qboId: true, splitKey: true },
            }),
        ]);
        const nameLinks = new Map(names.map((n) => [(0, tax_util_1.nameTaxKey)(n.name), { qboId: n.qboId }]));
        const subLinks = new Map(subs.map((s) => [s.id, { qboId: s.qboId, splitKey: s.splitKey }]));
        const all = (0, payees_util_1.buildPayeeRows)({
            payees,
            names: loaded.view.names,
            subs: [...loaded.subs.values()].flat(),
            nameLinks,
            subLinks,
        });
        const searched = all.filter((r) => (0, payees_util_1.payeeMatches)(r, loaded.view, { q: loaded.q, hits: loaded.hits }));
        const list = filter === 'ALL'
            ? searched
            : searched.filter((r) => (0, payees_util_1.payeeFilterOf)(r) === filter);
        const { items, nextOffset } = (0, names_query_util_1.pageOfNames)(list, offset, limit);
        const ids = items.flatMap((r) => r.entries.flatMap((e) => (e.kind === 'sub' ? [e.sub.id] : [])));
        const page = {
            rows: items,
            nextOffset,
            total: list.length,
            subDescriptions: (0, names_query_util_1.pickSubs)(loaded.view.subDescriptions, ids),
            subContains: (0, names_query_util_1.pickSubs)(loaded.view.subContains, ids),
        };
        if (offset !== 0)
            return page;
        const [tax, columns] = await Promise.all([
            this.tax.settings(scope),
            this.columns.view(scope),
        ]);
        return {
            ...page,
            head: {
                connected: true,
                reason: null,
                counts: (0, payees_util_1.payeeCounts)(searched),
                groups: loaded.view.groups,
                tax,
                columns: columns.columns,
                nameAnswers: columns.nameAnswers,
            },
        };
    }
    async namesPage(scope, q, offset, limit) {
        const { page, view } = await this.namesQuery.pageWithView(scope, { filter: 'ALL', q }, offset, limit);
        if (offset !== 0)
            return page;
        const [tax, columns, rules, { payees }] = await Promise.all([
            this.tax.settings(scope),
            this.columns.view(scope),
            this.prisma.customerNameRule.findMany({
                where: { ...(0, scope_1.scopeWhere)(scope), matchType: 'NAME' },
                select: { id: true, matchKey: true, name: true },
            }),
            this.readPayees(scope.companyId),
        ]);
        const orphanRuleIds = (0, staff_rules_pages_util_1.orphanNameRuleIds)(payees ? (0, staff_rules_pages_util_1.rulesInQuickBooks)(rules, payees) : rules, view.names);
        return {
            ...page,
            staffHead: {
                tax,
                columns: columns.columns,
                nameAnswers: columns.nameAnswers,
                count: (payees ?? view.names).length + orphanRuleIds.length,
                orphanRuleIds,
            },
        };
    }
    async itemsPage(scope, q, offset, limit) {
        const all = await this.productMemory.products(scope);
        const list = (0, staff_rules_pages_util_1.filterProducts)(all, q);
        const { items, nextOffset } = (0, names_query_util_1.pageOfNames)(list, offset, limit);
        if (offset !== 0)
            return { products: items, nextOffset, total: list.length };
        const rules = await this.prisma.customerItemRule.findMany({
            where: (0, scope_1.scopeWhere)(scope),
            orderBy: { updatedAt: 'desc' },
        });
        return {
            products: items,
            nextOffset,
            total: list.length,
            count: all.length + (0, staff_rules_pages_util_1.orphanItemRules)(rules, all, '').length,
            orphanItemRules: (0, staff_rules_pages_util_1.orphanItemRules)(rules, all, q).map((i) => ({
                id: i.id,
                itemKey: i.itemKey,
                category: i.category,
                name: i.name,
                updatedAt: i.updatedAt.toISOString(),
            })),
        };
    }
    async view(scope) {
        const [rules, items, rows, categories, { payees }] = await Promise.all([
            this.prisma.customerNameRule.findMany({
                where: { ...(0, scope_1.scopeWhere)(scope), matchType: { not: 'EXCEPTION' } },
                orderBy: { updatedAt: 'desc' },
            }),
            this.prisma.customerItemRule.findMany({
                where: (0, scope_1.scopeWhere)(scope),
                orderBy: { updatedAt: 'desc' },
            }),
            this.prisma.bankTransaction.findMany({
                where: { ...(0, scope_1.scopeWhere)(scope), splitOfId: null },
                select: { description: true, name: true },
            }),
            this.accounts.list(scope),
            this.readPayees(scope.companyId),
        ]);
        const byDescription = new Map();
        const byName = new Map();
        for (const r of rows) {
            const key = (0, name_memory_util_1.descriptionKey)(r.description);
            if (key) {
                const hit = byDescription.get(key);
                if (hit)
                    hit.rows++;
                else
                    byDescription.set(key, { rows: 1, example: r.description });
            }
            const name = (0, name_memory_util_1.cleanName)(r.name);
            if (name)
                byName.set((0, name_memory_util_1.nameKey)(name), (byName.get((0, name_memory_util_1.nameKey)(name)) ?? 0) + 1);
        }
        const views = await Promise.all(rules.map(async (r) => {
            const name = (0, name_memory_util_1.cleanName)(r.name);
            const description = r.matchType === 'DESCRIPTION'
                ? byDescription.get(r.matchKey)
                : undefined;
            const names = new Set([r.matchKey, ...(name ? [(0, name_memory_util_1.nameKey)(name)] : [])]);
            const contains = r.matchType === 'CONTAINS';
            const rowCount = contains
                ? rows.filter((t) => (0, name_memory_util_1.descriptionContains)(t.description, r.matchKey))
                    .length
                : r.matchType === 'DESCRIPTION'
                    ? (description?.rows ?? 0)
                    : [...names].reduce((n, k) => n + (byName.get(k) ?? 0), 0);
            return {
                id: r.id,
                matchType: contains
                    ? 'CONTAINS'
                    : r.matchType === 'NAME'
                        ? 'NAME'
                        : 'DESCRIPTION',
                matchKey: r.matchKey,
                example: contains
                    ? `Contains "${r.includeChars ?? r.matchKey}"`
                    : (description?.example ?? null),
                name,
                category: r.category,
                effectiveCategory: r.category ??
                    (name ? await this.nameMemory.categoryOfName(scope, name) : null),
                rows: rowCount,
                updatedAt: r.updatedAt.toISOString(),
            };
        }));
        const nameViews = views.filter((v) => v.matchType === 'NAME');
        const known = payees
            ? new Set((0, staff_rules_pages_util_1.rulesInQuickBooks)(nameViews, payees).map((v) => v.id))
            : null;
        return {
            descriptions: views.filter((v) => v.matchType !== 'NAME'),
            names: nameViews.filter((v) => v.rows > 0 || !known || known.has(v.id)),
            items: items.map((i) => ({
                id: i.id,
                itemKey: i.itemKey,
                category: i.category,
                name: i.name,
                updatedAt: i.updatedAt.toISOString(),
            })),
            categories,
        };
    }
};
exports.StaffRulesService = StaffRulesService;
exports.StaffRulesService = StaffRulesService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        customer_accounts_service_1.CustomerAccountsService,
        name_memory_service_1.NameMemoryService,
        product_memory_service_1.ProductMemoryService,
        names_query_service_1.NamesQueryService,
        tax_service_1.TaxService,
        custom_columns_service_1.CustomColumnsService,
        quickbooks_sync_service_1.QuickBooksSyncService])
], StaffRulesService);
//# sourceMappingURL=staff-rules.service.js.map