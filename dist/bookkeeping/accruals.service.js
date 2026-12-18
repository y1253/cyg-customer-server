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
exports.AccrualsService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const accrual_kinds_service_1 = require("./accrual-kinds.service");
const prisma_service_1 = require("../prisma/prisma.service");
const qbo_pull_util_1 = require("../quickbooks-sync/qbo-pull.util");
const bank_feed_util_1 = require("../bank-feeds/bank-feed.util");
const accruals_util_1 = require("./accruals.util");
const customer_accounts_service_1 = require("./customer-accounts.service");
const name_memory_service_1 = require("./name-memory.service");
const name_memory_util_1 = require("./name-memory.util");
const scope_1 = require("./scope");
const split_rules_service_1 = require("./split-rules.service");
const statement_source_1 = require("./statement-source");
const DONE_STATEMENT = { deletedAt: null, status: client_1.StatementStatus.DONE };
let AccrualsService = class AccrualsService {
    prisma;
    accounts;
    splitRules;
    kinds;
    names;
    constructor(prisma, accounts, splitRules, kinds, names) {
        this.prisma = prisma;
        this.accounts = accounts;
        this.splitRules = splitRules;
        this.kinds = kinds;
        this.names = names;
    }
    async create(scope, dto) {
        const party = this.party(dto.party);
        const kind = dto.kindId ? await this.kinds.find(scope, dto.kindId) : null;
        const type = kind?.baseType ?? dto.type;
        const date = dto.date ?? today();
        const category = await this.accounts.validCategory(scope, dto.category ??
            (await this.names.categoryOfName(scope, party)) ??
            'Uncategorized');
        const account = (0, accruals_util_1.accrualAccount)(type, party);
        const statementId = await this.statementFor(scope, type, account, date);
        const last = await this.prisma.bankTransaction.findFirst({
            where: { statementId },
            orderBy: { position: 'desc' },
            select: { position: true },
        });
        const amount = (0, accruals_util_1.accrualAmount)(type, dto.amount ?? 0);
        const description = dto.description?.trim() ||
            defaultDescription({ ...dto, type, label: kind?.name });
        const made = await this.prisma.bankTransaction.create({
            data: {
                ...(0, scope_1.scopeWhere)(scope),
                statementId,
                position: (last?.position ?? -1) + 1,
                postingDate: new Date(`${date}T00:00:00Z`),
                description,
                name: party,
                ruleName: party,
                amount: amount.toFixed(2),
                offsetAccount: category,
                ...(0, accruals_util_1.entryFor)(amount, account, category, type),
                manualEdit: true,
                accrualType: type,
                accrualKindId: kind?.id ?? null,
                docNumber: dto.docNumber?.trim() || null,
                dueDate: dto.dueDate ? new Date(`${dto.dueDate}T00:00:00Z`) : null,
            },
            select: { id: true },
        });
        await this.splitRules.applyToNew(scope, [made.id]);
        await this.refreshStatement(statementId);
        return made;
    }
    async edit(scope, id, dto) {
        const row = await this.find(scope, id);
        const type = row.accrualType;
        const family = await this.prisma.bankTransaction.findMany({
            where: { splitOfId: row.id },
            select: {
                id: true,
                name: true,
                amount: true,
                parentSplitId: true,
                debitAccount: true,
                creditAccount: true,
            },
        });
        const amount = dto.amount !== undefined
            ? (0, accruals_util_1.accrualAmount)(type, dto.amount)
            : Number(row.amount);
        if (dto.amount !== undefined && family.length) {
            const lines = family
                .filter((s) => s.parentSplitId === null)
                .reduce((n, s) => n + Math.round(Math.abs(Number(s.amount)) * 100), 0);
            if (lines > Math.round(Math.abs(amount) * 100)) {
                throw new common_1.BadRequestException(`Its lines add up to $${(lines / 100).toFixed(2)}, more than $${Math.abs(amount).toFixed(2)}`);
            }
        }
        const oldParty = row.name ?? '';
        const party = dto.party !== undefined ? this.party(dto.party) : oldParty;
        const oldAccount = (0, accruals_util_1.isIncoming)(type) ? row.debitAccount : row.creditAccount;
        const account = dto.party !== undefined ? (0, accruals_util_1.accrualAccount)(type, party) : oldAccount;
        const date = dto.date ?? row.postingDate?.toISOString().slice(0, 10) ?? today();
        const statementId = account !== oldAccount || dto.date !== undefined
            ? await this.statementFor(scope, type, account, date)
            : row.statementId;
        const category = dto.category !== undefined
            ? await this.accounts.validCategory(scope, dto.category)
            : row.offsetAccount;
        const swap = (side) => (side === oldAccount ? account : side);
        const postingDate = new Date(`${date}T00:00:00Z`);
        const label = await this.labelOf(row.accrualKindId);
        await this.prisma.$transaction([
            this.prisma.bankTransaction.update({
                where: { id: row.id },
                data: {
                    statementId,
                    postingDate,
                    name: party,
                    ruleName: party,
                    amount: amount.toFixed(2),
                    offsetAccount: category,
                    ...(0, accruals_util_1.entryFor)(amount, account, category, type),
                    ...(dto.description !== undefined && {
                        description: dto.description || defaultDescription({ type, party, label }),
                    }),
                    ...(dto.docNumber !== undefined && {
                        docNumber: dto.docNumber || null,
                    }),
                    ...(dto.dueDate !== undefined && {
                        dueDate: dto.dueDate ? new Date(`${dto.dueDate}T00:00:00Z`) : null,
                    }),
                },
            }),
            ...family.map((s) => this.prisma.bankTransaction.update({
                where: { id: s.id },
                data: {
                    statementId,
                    postingDate,
                    debitAccount: swap(s.debitAccount),
                    creditAccount: swap(s.creditAccount),
                    ...(s.name === oldParty && party !== oldParty && { name: party }),
                },
            })),
        ]);
        if (statementId !== row.statementId) {
            await this.refreshStatement(statementId);
            await this.refreshStatement(row.statementId);
        }
    }
    async remove(scope, id) {
        const row = await this.find(scope, id);
        await this.prisma.bankTransaction.delete({ where: { id: row.id } });
        await this.refreshStatement(row.statementId);
    }
    async find(scope, id) {
        const row = await this.prisma.bankTransaction.findFirst({
            where: {
                id,
                ...(0, scope_1.scopeWhere)(scope),
                splitOfId: null,
                accrualType: { not: null },
                statement: DONE_STATEMENT,
            },
        });
        if (!row)
            throw new common_1.NotFoundException('Accrual not found');
        return row;
    }
    async labelOf(kindId) {
        if (kindId === null)
            return undefined;
        const kind = await this.prisma.accrualKind.findUnique({
            where: { id: kindId },
            select: { name: true },
        });
        return kind?.name;
    }
    party(raw) {
        const party = (0, name_memory_util_1.cleanName)(raw);
        if (!party)
            throw new common_1.BadRequestException('Who is it for?');
        return party;
    }
    async statementFor(scope, type, account, date) {
        const { start, end } = (0, qbo_pull_util_1.monthBounds)(date);
        const periodStart = new Date(`${start}T00:00:00Z`);
        const found = await this.prisma.bankStatement.findFirst({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                source: statement_source_1.ACCRUAL_SOURCE,
                accountName: account,
                periodStart,
                deletedAt: null,
            },
            select: { id: true },
        });
        if (found)
            return found.id;
        const made = await this.prisma.bankStatement.create({
            data: {
                ...(0, scope_1.scopeWhere)(scope),
                filename: `${account} · ${(0, bank_feed_util_1.monthLabel)(start)}`.slice(0, 191),
                storageKey: '',
                sizeBytes: 0,
                source: statement_source_1.ACCRUAL_SOURCE,
                status: client_1.StatementStatus.DONE,
                verification: 'UNVERIFIED',
                accountName: account,
                accountNameByCustomer: account,
                accountKind: (0, accruals_util_1.isIncoming)(type) ? 'RECEIVABLE' : 'PAYABLE',
                periodStart,
                periodEnd: new Date(`${end}T00:00:00Z`),
                processedAt: new Date(),
            },
            select: { id: true },
        });
        return made.id;
    }
    async refreshStatement(statementId) {
        const count = await this.prisma.bankTransaction.count({
            where: { statementId, splitOfId: null },
        });
        await this.prisma.bankStatement.update({
            where: { id: statementId },
            data: count
                ? { transactionCount: count }
                : { transactionCount: 0, deletedAt: new Date() },
        });
    }
};
exports.AccrualsService = AccrualsService;
exports.AccrualsService = AccrualsService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        customer_accounts_service_1.CustomerAccountsService,
        split_rules_service_1.SplitRulesService,
        accrual_kinds_service_1.AccrualKindsService,
        name_memory_service_1.NameMemoryService])
], AccrualsService);
const LABELS = {
    INVOICE: 'Invoice',
    ESTIMATE: 'Estimate',
    BILL: 'Bill',
    PURCHASE_ORDER: 'Purchase order',
};
function defaultDescription(a) {
    const no = a.docNumber?.trim() ? ` #${a.docNumber.trim()}` : '';
    return `${a.label ?? LABELS[a.type]}${no} - ${a.party.trim()}`.slice(0, 512);
}
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
//# sourceMappingURL=accruals.service.js.map