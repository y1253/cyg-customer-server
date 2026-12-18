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
var SplitRulesService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.SplitRulesService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const prisma_service_1 = require("../prisma/prisma.service");
const customer_accounts_service_1 = require("./customer-accounts.service");
const custom_column_defaults_1 = require("./custom-column-defaults");
const accruals_util_1 = require("./accruals.util");
const scope_1 = require("./scope");
const split_rules_util_1 = require("./split-rules.util");
const splits_util_1 = require("./splits.util");
const name_memory_util_1 = require("./name-memory.util");
const sub_name_parents_1 = require("./sub-name-parents");
const tax_util_1 = require("./tax.util");
const DONE = { deletedAt: null, status: client_1.StatementStatus.DONE };
let SplitRulesService = SplitRulesService_1 = class SplitRulesService {
    prisma;
    accounts;
    logger = new common_1.Logger(SplitRulesService_1.name);
    constructor(prisma, accounts) {
        this.prisma = prisma;
        this.accounts = accounts;
    }
    async rules(scope) {
        const rows = await this.prisma.taxAgency.findMany({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                deletedAt: null,
                OR: [{ groupId: null, active: true }, { group: { active: true } }],
            },
            include: { rates: true },
            orderBy: { createdAt: 'asc' },
        });
        return new Map(rows.map((a) => [
            a.id,
            {
                id: a.id,
                name: a.name,
                category: a.category,
                groupId: a.groupId,
                rates: a.rates.map((r) => ({
                    kind: r.kind,
                    mode: r.mode,
                    rate: Number(r.rate),
                    amount: r.amount === null ? null : Number(r.amount),
                })),
            },
        ]));
    }
    async apply(scope, target = {}) {
        const rules = await this.rules(scope);
        if (!rules.size)
            return 0;
        const picks = await this.prisma.ledgerNameAgency.findMany({
            where: { ...(0, scope_1.scopeWhere)(scope), appliedAt: { not: null } },
            select: { name: true, agencyId: true, alone: true },
            orderBy: { agencyId: 'asc' },
        });
        const wantRule = (id) => rules.has(id) && (!target.ruleIds || target.ruleIds.includes(id));
        const rulesOf = new Map();
        for (const p of picks) {
            if (!wantRule(p.agencyId))
                continue;
            const k = (0, tax_util_1.nameTaxKey)(p.name);
            const rule = rules.get(p.agencyId);
            rulesOf.set(k, [
                ...(rulesOf.get(k) ?? []),
                p.alone ? { ...rule, groupId: null } : rule,
            ]);
        }
        if (!rulesOf.size)
            return 0;
        const ownSubs = await this.ownRuleSubNames(scope);
        const parents = await this.parentsFor(scope, target, ownSubs);
        let made = 0;
        const touched = [];
        for (const p of parents) {
            const lines = [this.lineOf(p, ownSubs)];
            const done = new Set(p.splits
                .filter((s) => s.splitRuleId !== null)
                .map((s) => `${s.ruleSourceId}:${s.splitRuleId}`));
            let n = 0;
            for (const line of lines) {
                const todo = (rulesOf.get(line.key) ?? []).filter((r) => !done.has(`${line.sourceId}:${r.id}`));
                if (!todo.length)
                    continue;
                const splits = (0, split_rules_util_1.stepSplits)(line.amount, todo);
                if (!splits.length)
                    continue;
                n += await this.write(scope, p, line, splits);
            }
            if (n) {
                made += n;
                touched.push(p.id);
            }
        }
        if (touched.length)
            await (0, sub_name_parents_1.syncParentSubNames)(this.prisma, scope, touched);
        return made;
    }
    async applyOnce(scope, unit, rows) {
        const { todo, key, label, alone } = await this.oneTimeRules(scope, unit);
        const parents = await this.parentsFor(scope, 'transactionId' in rows
            ? { transactionIds: [rows.transactionId] }
            : { names: [rows.name] }, new Map());
        if ('transactionId' in rows && !parents.length)
            throw new common_1.BadRequestException('Split rules cut a whole transaction of a read statement — not a split');
        let split = 0;
        const touched = [];
        const left = new Set();
        const picked = new Set();
        for (const p of parents) {
            const line = this.lineOf(p, new Map());
            const done = new Set(p.splits
                .filter((s) => s.splitRuleId !== null)
                .map((s) => `${s.ruleSourceId}:${s.splitRuleId}`));
            const rules = todo.filter((r) => !done.has(`${line.sourceId}:${r.id}`));
            const splits = rules.length ? (0, split_rules_util_1.stepSplits)(line.amount, rules) : [];
            if (!splits.length)
                continue;
            const name = (0, name_memory_util_1.cleanName)(p.name);
            if (name) {
                const sub = await (0, sub_name_parents_1.ensureSplitSubName)(this.prisma, scope, name, p.offsetAccount, key, label);
                if (!picked.has(sub.id)) {
                    await this.pickOnce(scope, sub.name, todo, alone);
                    picked.add(sub.id);
                }
                if (p.subNameId !== sub.id) {
                    await this.prisma.bankTransaction.update({
                        where: { id: p.id },
                        data: { subNameId: sub.id },
                    });
                    if (p.subNameId !== null)
                        left.add(p.subNameId);
                }
            }
            await this.write(scope, p, line, splits);
            split++;
            touched.push(p.id);
        }
        for (const id of left)
            await (0, sub_name_parents_1.dropUnusedSubName)(this.prisma, scope, id);
        if (touched.length)
            await (0, sub_name_parents_1.syncParentSubNames)(this.prisma, scope, touched);
        return { split, skipped: parents.length - split };
    }
    async pickOnce(scope, subName, todo, alone) {
        const has = await this.prisma.ledgerNameAgency.findMany({
            where: { ...(0, scope_1.scopeWhere)(scope), name: subName },
            select: { agencyId: true },
        });
        const ids = new Set(has.map((h) => h.agencyId));
        const data = todo
            .filter((r) => !ids.has(r.id))
            .map((r) => ({
            ...(0, scope_1.scopeWhere)(scope),
            name: subName,
            agencyId: r.id,
            alone,
            appliedAt: new Date(),
        }));
        if (data.length)
            await this.prisma.ledgerNameAgency.createMany({ data });
    }
    async oneTimeRules(scope, unit) {
        const rules = await this.rules(scope);
        if ('groupId' in unit) {
            const group = await this.prisma.splitGroup.findFirst({
                where: { id: unit.groupId, ...(0, scope_1.scopeWhere)(scope), deletedAt: null },
                select: { id: true, name: true, active: true },
            });
            if (!group)
                throw new common_1.NotFoundException('Split group not found');
            if (!group.active)
                throw new common_1.BadRequestException(`“${group.name}” is switched off`);
            const todo = [...rules.values()].filter((r) => r.groupId === group.id);
            if (!todo.length)
                throw new common_1.BadRequestException(`“${group.name}” has no split rules`);
            return { todo, key: `g${group.id}`, label: group.name, alone: false };
        }
        const agency = await this.prisma.taxAgency.findFirst({
            where: { id: unit.agencyId, ...(0, scope_1.scopeWhere)(scope), deletedAt: null },
            select: { id: true, name: true },
        });
        if (!agency)
            throw new common_1.NotFoundException('Split rule not found');
        const rule = rules.get(agency.id);
        if (!rule)
            throw new common_1.BadRequestException(`“${agency.name}” is switched off`);
        return {
            todo: [{ ...rule, groupId: null }],
            key: `r${agency.id}`,
            label: agency.name,
            alone: rule.groupId !== null,
        };
    }
    async applyToNew(scope, transactionIds) {
        if (!transactionIds.length)
            return;
        try {
            await (0, sub_name_parents_1.fileUnderSubNames)(this.prisma, scope);
            const made = await this.apply(scope, { transactionIds });
            await (0, custom_column_defaults_1.fillNameAnswers)(this.prisma, scope, { transactionIds });
            if (made)
                this.logger.log(`book ${scope.bookId}: ${made} rule split(s) on ${transactionIds.length} new row(s)`);
        }
        catch (err) {
            this.logger.warn(`book ${scope.bookId}: split rules not applied to new rows: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    async ownRuleSubNames(scope) {
        const subs = await this.prisma.subName.findMany({
            where: { bookId: scope.bookId, ownAgencies: true },
            select: { id: true, name: true },
        });
        return new Map(subs.map((s) => [s.id, s.name]));
    }
    async parentsFor(scope, target, ownSubs) {
        const or = [];
        if (target.names) {
            const keys = new Set(target.names.map(tax_util_1.nameTaxKey));
            const subIds = [...ownSubs]
                .filter(([, name]) => keys.has((0, tax_util_1.nameTaxKey)(name)))
                .map(([id]) => id);
            or.push({ name: { in: target.names } });
            if (keys.has((0, tax_util_1.nameTaxKey)(null)))
                or.push({ name: null });
            if (subIds.length)
                or.push({ subNameId: { in: subIds } });
        }
        return this.prisma.bankTransaction.findMany({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                splitOfId: null,
                statement: DONE,
                ...(target.transactionIds && { id: { in: target.transactionIds } }),
                ...(or.length && { OR: or }),
            },
            include: { splits: { orderBy: { id: 'asc' } } },
        });
    }
    lineOf(p, ownSubs) {
        const totals = (0, splits_util_1.splitTotals)(p.splits.map((s) => ({
            splitOfId: s.splitOfId,
            amount: Number(s.amount),
        })));
        return {
            parentId: p.id,
            sourceId: p.id,
            key: (0, tax_util_1.nameTaxKey)((p.subNameId !== null && ownSubs.get(p.subNameId)) || p.name),
            amount: (0, splits_util_1.remainderOf)({ ...p, amount: Number(p.amount) }, totals),
        };
    }
    async write(scope, p, line, splits, names = []) {
        const parentAmount = Number(p.amount);
        const bank = (0, accruals_util_1.bankSideOf)(parentAmount, p.debitAccount, p.creditAccount, p.accrualType);
        const subOf = new Map();
        for (const s of splits) {
            if (subOf.has(s.category))
                continue;
            subOf.set(s.category, p.name && s.category !== p.offsetAccount
                ? (await (0, sub_name_parents_1.ensureSubName)(this.prisma, scope, p.name, s.category, false))
                    .id
                : null);
        }
        await this.prisma.$transaction(splits.map((s, i) => this.prisma.bankTransaction.create({
            data: {
                ...(0, scope_1.scopeWhere)(scope),
                statementId: p.statementId,
                position: p.position,
                pendingDate: p.pendingDate,
                postingDate: p.postingDate,
                description: p.description,
                name: names[i] ?? p.name,
                subNameId: names[i] ? null : subOf.get(s.category),
                amount: (0, splits_util_1.signedLike)(parentAmount, s.amount, p.accrualType).toFixed(2),
                offsetAccount: s.category,
                ...(0, accruals_util_1.entryFor)(parentAmount, bank, s.category, p.accrualType),
                manualEdit: true,
                splitOfId: p.id,
                accrualType: p.accrualType,
                accrualKindId: p.accrualKindId,
                splitRuleId: s.ruleId,
                ruleSourceId: line.sourceId,
            },
        })));
        return splits.length;
    }
    onApplicationBootstrap() {
        setTimeout(() => void this.convertAll(), 80_000).unref();
    }
    async convertAll() {
        try {
            const books = await this.prisma.ledgerNameAgency.groupBy({
                by: ['customerId', 'bookId', 'companyId'],
                where: { appliedAt: null },
            });
            for (const b of books) {
                const made = await this.convertBook(b);
                if (made)
                    this.logger.log(`book ${b.bookId}: ${made} tax line(s) written as rule splits`);
            }
        }
        catch (err) {
            this.logger.warn(`tax lines not converted: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    async convertBook(scope) {
        const picks = await this.prisma.ledgerNameAgency.findMany({
            where: { ...(0, scope_1.scopeWhere)(scope), appliedAt: null },
            select: { name: true, agencyId: true, lineName: true },
        });
        if (!picks.length)
            return 0;
        const [agencyRows, named, ctx, ownSubs] = await Promise.all([
            this.prisma.taxAgency.findMany({
                where: {
                    ...(0, scope_1.scopeWhere)(scope),
                    deletedAt: null,
                    OR: [{ groupId: null, active: true }, { group: { active: true } }],
                },
                include: { rates: true },
                orderBy: { createdAt: 'asc' },
            }),
            this.prisma.transactionTax.findMany({
                where: { ...(0, scope_1.scopeWhere)(scope), name: { not: null } },
                select: { transactionId: true, agencyId: true, name: true },
            }),
            this.typeContext(scope),
            this.ownRuleSubNames(scope),
        ]);
        const agencies = agencyRows.map((a) => ({
            id: a.id,
            name: a.name,
            rates: Object.fromEntries(a.rates
                .filter((r) => r.mode === 'PERCENT')
                .map((r) => [r.kind, Number(r.rate)])),
        }));
        const agenciesOf = new Map();
        for (const p of picks) {
            const key = (0, tax_util_1.nameTaxKey)(p.name);
            agenciesOf.set(key, [...(agenciesOf.get(key) ?? []), p.agencyId]);
        }
        const nameOf = new Map(named.map((n) => [`${n.transactionId}:${n.agencyId}`, n.name]));
        const alwaysOf = new Map(picks.flatMap((p) => p.lineName
            ? [[`${(0, tax_util_1.nameTaxKey)(p.name)}:${p.agencyId}`, p.lineName]]
            : []));
        const parents = await this.prisma.bankTransaction.findMany({
            where: { ...(0, scope_1.scopeWhere)(scope), splitOfId: null, statement: DONE },
            include: { splits: { orderBy: { id: 'asc' } } },
        });
        let made = 0;
        for (const p of parents) {
            const lines = [this.lineOf(p, ownSubs)];
            const taxed = (0, tax_util_1.nameTaxLines)(lines.map((l) => ({
                id: l.sourceId,
                name: l.key,
                offsetAccount: p.offsetAccount,
                amount: l.amount,
            })), agenciesOf, agencies, ctx);
            if (!taxed.size)
                continue;
            for (const line of lines) {
                const tl = taxed.get(line.sourceId);
                if (!tl?.length)
                    continue;
                const amounts = (0, tax_util_1.includedTaxes)(line.amount, tl.map((t) => t.rate));
                const splits = tl
                    .map((t, i) => ({
                    ruleId: t.agencyId,
                    category: t.agency,
                    amount: amounts[i],
                }))
                    .filter((s) => s.amount > 0);
                if (!splits.length)
                    continue;
                const names = tl.map((t) => nameOf.get(`${line.sourceId}:${t.agencyId}`) ??
                    alwaysOf.get(`${line.key}:${t.agencyId}`) ??
                    null);
                made += await this.write(scope, p, line, splits, names);
            }
        }
        await this.prisma.$transaction([
            this.prisma.ledgerNameAgency.updateMany({
                where: { ...(0, scope_1.scopeWhere)(scope), appliedAt: null },
                data: { appliedAt: new Date() },
            }),
            this.prisma.transactionTax.deleteMany({ where: (0, scope_1.scopeWhere)(scope) }),
        ]);
        const used = await this.prisma.bankTransaction.groupBy({
            by: ['subNameId'],
            where: { ...(0, scope_1.scopeWhere)(scope), subNameId: { not: null } },
        });
        const usedIds = new Set(used.map((u) => u.subNameId));
        const names = new Set(agencyRows.map((a) => a.name));
        const empty = (await this.prisma.subName.findMany({
            where: { bookId: scope.bookId },
            select: { id: true, category: true },
        })).filter((s) => names.has(s.category) && !usedIds.has(s.id));
        if (empty.length)
            await this.prisma.subName.deleteMany({
                where: { id: { in: empty.map((s) => s.id) } },
            });
        await (0, sub_name_parents_1.syncParentSubNames)(this.prisma, scope);
        return made;
    }
    async typeContext(scope) {
        const [overrides, custom, agencies] = await Promise.all([
            this.accounts.overrides(scope),
            this.accounts.types(scope),
            this.prisma.taxAgency.findMany({
                where: (0, scope_1.scopeWhere)(scope),
                select: { name: true },
            }),
        ]);
        return {
            overrides,
            custom,
            liabilities: new Set(agencies.map((a) => a.name)),
        };
    }
};
exports.SplitRulesService = SplitRulesService;
exports.SplitRulesService = SplitRulesService = SplitRulesService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        customer_accounts_service_1.CustomerAccountsService])
], SplitRulesService);
//# sourceMappingURL=split-rules.service.js.map