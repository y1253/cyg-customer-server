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
var QboPullService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.QboPullService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const prisma_service_1 = require("../prisma/prisma.service");
const qbo_pull_util_1 = require("../quickbooks-sync/qbo-pull.util");
const quickbooks_sync_service_1 = require("../quickbooks-sync/quickbooks-sync.service");
const chart_of_accounts_1 = require("./chart-of-accounts");
const ledger_util_1 = require("./ledger.util");
const merge_names_1 = require("./merge-names");
const name_memory_service_1 = require("./name-memory.service");
const qbo_group_lock_1 = require("./qbo-group-lock");
const qbo_import_service_1 = require("./qbo-import.service");
const qbo_import_util_1 = require("./qbo-import.util");
const scope_1 = require("./scope");
const sub_name_parents_1 = require("./sub-name-parents");
const sub_names_service_1 = require("./sub-names.service");
const ROW_SELECT = {
    id: true,
    qboId: true,
    qboType: true,
    qboSyncedAt: true,
    postingDate: true,
    pendingDate: true,
    amount: true,
    description: true,
    name: true,
    offsetAccount: true,
    debitAccount: true,
    creditAccount: true,
    statement: {
        select: {
            source: true,
            accountName: true,
            plaidAccount: { select: { qboAccountId: true } },
        },
    },
};
const qboKey = (type, id) => `${type}:${id}`;
const money = (cents) => (cents / 100).toFixed(2);
const day = (d) => d.toISOString().slice(0, 10);
let QboPullService = QboPullService_1 = class QboPullService {
    prisma;
    imports;
    names;
    subNames;
    qbo;
    logger = new common_1.Logger(QboPullService_1.name);
    running = new Set();
    constructor(prisma, imports, names, subNames, qbo) {
        this.prisma = prisma;
        this.imports = imports;
        this.names = names;
        this.subNames = subNames;
        this.qbo = qbo;
    }
    async pull(scope, input) {
        if (this.running.has(scope.bookId))
            return { ...empty(), errors: ['A sync of this book is already running'] };
        this.running.add(scope.bookId);
        try {
            return await this.run(scope, input);
        }
        finally {
            this.running.delete(scope.bookId);
        }
    }
    async run(scope, input) {
        const since = typeof input.since === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input.since)
            ? input.since.slice(0, 10)
            : null;
        const txns = (0, qbo_pull_util_1.cleanPullTxns)(input.txns);
        const result = { ...empty(), transactions: txns.length };
        const { errors } = result;
        const catList = new Map();
        for (const t of txns)
            for (const l of t.lines)
                catList.set(l.category, l.categoryType);
        const { map: catMap } = await this.imports.categories(scope, [...catList.entries()].map(([name, type]) => ({ name, type })), errors);
        const ours = (c) => catMap.get(c.toLowerCase()) ?? chart_of_accounts_1.UNCATEGORIZED;
        const { targets, merges, renames } = await this.planPayees(scope, txns, ours, result);
        const targetOf = (t) => {
            if (!t.payee)
                return null;
            const cat = t.lines[0] ? ours(t.lines[0].category) : chart_of_accounts_1.UNCATEGORIZED;
            const m = targets.get((0, qbo_pull_util_1.payeeKey)(t.payee));
            return m ? (m.get(cat) ?? m.get('') ?? null) : null;
        };
        const rows = await this.prisma.bankTransaction.findMany({
            where: { ...(0, scope_1.scopeWhere)(scope), splitOfId: null, accrualType: null },
            select: ROW_SELECT,
        });
        const byQbo = new Map();
        for (const r of rows)
            if (r.qboId && r.qboType)
                byQbo.set(qboKey(r.qboType, r.qboId), r);
        const unlinked = txns.filter((t) => !byQbo.has(qboKey(t.type, t.qboId)));
        const matched = (0, qbo_import_util_1.matchTxns)(unlinked.map(toHistory), rows
            .filter((r) => !r.qboId && r.statement.source !== 'QUICKBOOKS')
            .map(toBookRow));
        const byId = new Map(rows.map((r) => [r.id, r]));
        const toCreate = [];
        for (const t of txns) {
            let row = byQbo.get(qboKey(t.type, t.qboId));
            const isNew = !row;
            if (!row) {
                const m = matched.get(t.qboId);
                row = m ? byId.get(m.id) : undefined;
            }
            if (!row) {
                toCreate.push(t);
                continue;
            }
            const fromQbo = row.statement.source === 'QUICKBOOKS';
            if (!isNew &&
                !(0, qbo_pull_util_1.changedInQbo)(t.updatedAt, row.qboSyncedAt) &&
                !(0, qbo_pull_util_1.receivableRefile)(t, row.offsetAccount, ours)) {
                result.unchanged++;
                continue;
            }
            try {
                await this.updateRow(scope, row, t, targetOf(t), ours, fromQbo);
                if (isNew)
                    result.linked++;
                else
                    result.updated++;
            }
            catch (err) {
                errors.push(`transaction ${t.type} ${t.qboId}: ${msg(err)}`);
            }
        }
        result.created = await this.createRows(scope, toCreate, targetOf, ours, errors);
        result.deleted = await this.deleteGone(scope, txns, since);
        await this.recount(scope);
        for (const m of merges) {
            try {
                await (0, merge_names_1.mergeNamesAndQuickBooks)(this.prisma, this.subNames, this.qbo, scope, {
                    from: m.from,
                    into: m.into,
                });
                result.merged++;
            }
            catch (err) {
                errors.push(`moving “${m.from}” under “${m.into}”: ${msg(err)}`);
            }
        }
        for (const r of renames) {
            let name = r.name;
            try {
                await this.subNames.setSettings(scope, r.id, { name: r.name });
            }
            catch (err) {
                const sub = await this.prisma.subName.findUnique({
                    where: { id: r.id },
                    select: { name: true },
                });
                name = sub?.name ?? r.name;
                this.logger.log(`${(0, scope_1.bookLabel)(scope)}: sub-name #${r.id} kept “${name}” (${msg(err)})`);
            }
            await this.prisma.subName.updateMany({
                where: { id: r.id, bookId: scope.bookId },
                data: { qboLinkedAs: name },
            });
        }
        await this.qbo.relinkNames(scope);
        await this.names.syncProvenance(scope);
        this.qbo.syncSoon(scope.bookId);
        this.logger.log(`${(0, scope_1.bookLabel)(scope)}: QuickBooks sync — ${txns.length} transaction(s): ${result.created} made, ` +
            `${result.updated} updated, ${result.linked} linked, ${result.unchanged} unchanged, ` +
            `${result.deleted} deleted, ${result.grouped} payee group(s), ${result.merged} name(s) moved, ` +
            `${errors.length} problem(s)`);
        return result;
    }
    async planPayees(scope, txns, ours, result) {
        const targets = new Map();
        const merges = [];
        const renames = [];
        const [names, subs] = await Promise.all([
            this.prisma.ledgerName.findMany({
                where: (0, scope_1.scopeWhere)(scope),
                select: { id: true, name: true, qboId: true, qboType: true },
            }),
            this.prisma.subName.findMany({
                where: { bookId: scope.bookId },
                select: {
                    id: true,
                    nameId: true,
                    name: true,
                    category: true,
                    splitKey: true,
                    qboId: true,
                    qboType: true,
                    qboLinkedAs: true,
                },
            }),
        ]);
        const nameById = new Map(names.map((n) => [n.id, n.name]));
        const linkedName = new Map();
        for (const n of names)
            if (n.qboId && n.qboType)
                linkedName.set(qboKey(n.qboType, n.qboId), n.name);
        const linkedSub = new Map();
        for (const s of subs)
            if (s.qboId && s.qboType && !linkedSub.has(qboKey(s.qboType, s.qboId)))
                linkedSub.set(qboKey(s.qboType, s.qboId), s);
        const nameByKey = new Map(names.map((n) => [n.name.toLowerCase(), n.name]));
        const ownSub = new Map();
        for (const s of subs)
            for (const n of [s.name, s.qboLinkedAs])
                if (n && !ownSub.has(n.trim().toLowerCase()))
                    ownSub.set(n.trim().toLowerCase(), s);
        const set = (key, cat, t) => {
            const m = targets.get(key) ?? new Map();
            if (!m.has(cat))
                m.set(cat, t);
            targets.set(key, m);
        };
        const link = async (where, payee, linkedAs) => {
            const group = await (0, qbo_group_lock_1.groupForQboType)(this.prisma, scope, payee.type);
            const data = {
                qboId: payee.id,
                qboType: payee.type,
                qboLinkedAs: linkedAs,
                ...(group ? { group } : {}),
            };
            if ('nameId' in where)
                await this.prisma.ledgerName.updateMany({
                    where: { id: where.nameId, qboId: null },
                    data,
                });
            else
                await this.prisma.subName.updateMany({
                    where: { id: where.subNameId, bookId: scope.bookId, qboId: null },
                    data,
                });
        };
        const all = [...(0, qbo_pull_util_1.payeeCategories)(txns).values()];
        const plain = all.filter((p) => {
            const sub = linkedSub.get((0, qbo_pull_util_1.payeeKey)(p.payee)) ??
                ownSub.get(p.payee.name.trim().toLowerCase());
            if (sub && ownSub.get(p.payee.name.trim().toLowerCase()) === sub) {
                const parent = nameById.get(sub.nameId);
                if (parent) {
                    set((0, qbo_pull_util_1.payeeKey)(p.payee), '', { name: parent, subNameId: sub.id });
                    return false;
                }
            }
            let base = (0, qbo_pull_util_1.mixBase)(p.payee.name);
            for (let b = base && (0, qbo_pull_util_1.mixBase)(base); b; b = (0, qbo_pull_util_1.mixBase)(b))
                base = b;
            if (!base)
                return true;
            set((0, qbo_pull_util_1.payeeKey)(p.payee), '', {
                name: nameByKey.get(base.toLowerCase()) ?? base,
                subNameId: null,
            });
            return false;
        });
        for (const idx of (0, qbo_pull_util_1.groupLookAlikes)(plain.map((p) => p.payee.name))) {
            const members = idx
                .map((i) => plain[i])
                .sort((a, b) => b.count - a.count);
            const anchored = members
                .map((m) => linkedSub.get((0, qbo_pull_util_1.payeeKey)(m.payee)))
                .find(Boolean);
            const existingOf = (p) => {
                const n = linkedName.get((0, qbo_pull_util_1.payeeKey)(p)) ??
                    nameByKey.get(p.name.toLowerCase()) ??
                    null;
                return n && !ownSub.has(n.trim().toLowerCase()) ? n : null;
            };
            if (members.length === 1 && !anchored) {
                const { payee, categories } = members[0];
                const name = existingOf(payee) ?? payee.name;
                const nameId = await (0, sub_name_parents_1.ledgerNameId)(this.prisma, scope, name);
                await link({ nameId }, payee, name);
                const cats = [...new Set(categories.map(ours))];
                if (cats.length < 2) {
                    set((0, qbo_pull_util_1.payeeKey)(payee), '', { name, subNameId: null });
                    continue;
                }
                for (const c of cats) {
                    const sub = await (0, sub_name_parents_1.ensureSubName)(this.prisma, scope, name, c);
                    await link({ subNameId: sub.id }, payee, sub.name);
                    set((0, qbo_pull_util_1.payeeKey)(payee), c, { name, subNameId: sub.id });
                }
                set((0, qbo_pull_util_1.payeeKey)(payee), '', { name, subNameId: null });
                continue;
            }
            const parent = anchored
                ? (nameById.get(anchored.nameId) ?? members[0].payee.name)
                : (0, qbo_pull_util_1.parentNameOf)(members.map((m) => ({ name: m.payee.name, count: m.count })));
            await (0, sub_name_parents_1.ledgerNameId)(this.prisma, scope, parent);
            if (members.length > 1)
                result.grouped++;
            const taken = new Set();
            for (const m of members) {
                const key = (0, qbo_pull_util_1.payeeKey)(m.payee);
                const own = linkedSub.get(key);
                const cats = [...new Set(m.categories.map(ours))];
                for (let i = 0; i < cats.length; i++) {
                    const c = cats[i];
                    if (own &&
                        own.category === c &&
                        nameById.get(own.nameId) === parent) {
                        set(key, c, { name: parent, subNameId: own.id });
                        taken.add(c);
                        continue;
                    }
                    const sub = await (0, sub_name_parents_1.ensureSubName)(this.prisma, scope, parent, c);
                    set(key, c, { name: parent, subNameId: sub.id });
                    if (taken.has(c))
                        continue;
                    taken.add(c);
                    const wanted = (0, qbo_pull_util_1.lookAlikeKey)(m.payee.name) === (0, qbo_pull_util_1.lookAlikeKey)(parent)
                        ? sub.name
                        : i === 0
                            ? m.payee.name
                            : `${m.payee.name} - ${c}`;
                    await link({ subNameId: sub.id }, m.payee, wanted);
                    if (wanted !== sub.name)
                        renames.push({ id: sub.id, name: wanted });
                }
                const first = targets.get(key)?.get(cats[0] ?? '');
                if (first)
                    set(key, '', first);
                const existing = existingOf(m.payee);
                if (existing &&
                    (0, qbo_pull_util_1.lookAlikeKey)(existing) !== (0, qbo_pull_util_1.lookAlikeKey)(parent) &&
                    !merges.some((x) => x.from === existing))
                    merges.push({ from: existing, into: parent });
            }
        }
        return { targets, merges, renames };
    }
    async updateRow(scope, row, t, target, ours, fromQbo) {
        const amount = fromQbo ? t.cents / 100 : Number(row.amount);
        const category = t.lines[0] ? ours(t.lines[0].category) : chart_of_accounts_1.UNCATEGORIZED;
        const bank = Number(row.amount) < 0 ? row.creditAccount : row.debitAccount;
        await this.prisma.bankTransaction.update({
            where: { id: row.id },
            data: {
                name: target?.name ?? row.name,
                subNameId: target ? target.subNameId : undefined,
                offsetAccount: category,
                ...(0, ledger_util_1.doubleEntry)(amount, bank, category),
                ...(fromQbo
                    ? {
                        amount: money(t.cents),
                        postingDate: new Date(`${t.date}T00:00:00Z`),
                        description: (t.memo ?? t.payee?.name ?? row.description).slice(0, 512),
                    }
                    : {}),
                ...this.qboFields(t, target, ours, fromQbo),
            },
        });
        if (fromQbo)
            await this.writeSplits(scope, [{ id: row.id, txn: t }], ours);
    }
    qboFields(t, target, ours, withBank) {
        const accounts = {};
        for (const l of t.lines)
            if (l.accountId && !(ours(l.category) in accounts))
                accounts[ours(l.category)] = l.accountId;
        const refs = {
            payee: t.payee && target
                ? {
                    name: target.name,
                    subNameId: target.subNameId,
                    mix: new Set(t.lines.map((l) => ours(l.category))).size > 1,
                    id: t.payee.id,
                    type: t.payee.type,
                }
                : null,
            accounts,
            ...(withBank && t.bankAccountId
                ? { bank: { id: t.bankAccountId, kind: t.bankKind } }
                : {}),
            ...(t.locked ? { locked: true } : {}),
        };
        return {
            qboId: t.qboId,
            qboType: t.type,
            qboHash: quickbooks_sync_service_1.QBO_PULLED_HASH,
            qboSyncedAt: new Date(),
            qboError: null,
            qboRefs: refs,
        };
    }
    async createRows(scope, txns, targetOf, ours, errors) {
        if (!txns.length)
            return 0;
        const feedFolders = new Set((await this.prisma.plaidAccount.findMany({
            where: { item: { bookId: scope.bookId } },
            select: { accountName: true },
        })).map((a) => a.accountName.toLowerCase()));
        const folderOf = (t) => {
            const name = (t.bankAccountName ?? 'QuickBooks').slice(0, 170);
            return feedFolders.has(name.toLowerCase())
                ? `${name} (QuickBooks)`
                : name;
        };
        const statements = new Map();
        const existing = await this.prisma.bankStatement.findMany({
            where: { ...(0, scope_1.scopeWhere)(scope), source: 'QUICKBOOKS', deletedAt: null },
            select: { id: true, accountName: true, periodStart: true },
        });
        for (const s of existing)
            if (s.accountName && s.periodStart)
                statements.set(`${s.accountName.toLowerCase()}|${day(s.periodStart)}`, s.id);
        const data = [];
        let position = 0;
        for (const t of [...txns].sort((a, b) => a.date.localeCompare(b.date))) {
            try {
                const folder = folderOf(t);
                const { start, end } = (0, qbo_pull_util_1.monthBounds)(t.date);
                const key = `${folder.toLowerCase()}|${start}`;
                let statementId = statements.get(key);
                if (!statementId) {
                    statementId = (await this.prisma.bankStatement.create({
                        data: {
                            ...(0, scope_1.scopeWhere)(scope),
                            filename: `${folder} · ${(0, qbo_pull_util_1.monthLabel)(t.date)}`.slice(0, 191),
                            storageKey: '',
                            sizeBytes: 0,
                            source: 'QUICKBOOKS',
                            status: client_1.StatementStatus.DONE,
                            verification: 'UNVERIFIED',
                            accountName: folder,
                            accountKind: t.bankKind,
                            periodStart: new Date(`${start}T00:00:00Z`),
                            periodEnd: new Date(`${end}T00:00:00Z`),
                            processedAt: new Date(),
                        },
                        select: { id: true },
                    })).id;
                    statements.set(key, statementId);
                }
                const target = targetOf(t);
                const category = t.lines[0] ? ours(t.lines[0].category) : chart_of_accounts_1.UNCATEGORIZED;
                const amount = t.cents / 100;
                data.push({
                    ...(0, scope_1.scopeWhere)(scope),
                    statementId,
                    position: position++,
                    postingDate: new Date(`${t.date}T00:00:00Z`),
                    description: (t.memo ??
                        t.payee?.name ??
                        'QuickBooks transaction').slice(0, 512),
                    name: target?.name ?? null,
                    subNameId: target?.subNameId ?? null,
                    amount: money(t.cents),
                    offsetAccount: category,
                    ...(0, ledger_util_1.doubleEntry)(amount, folder, category),
                    externalId: `qbo:${t.type}:${t.qboId}`,
                    ...this.qboFields(t, target, ours, true),
                });
            }
            catch (err) {
                errors.push(`transaction ${t.type} ${t.qboId}: ${msg(err)}`);
            }
        }
        for (let i = 0; i < data.length; i += 500)
            await this.prisma.bankTransaction.createMany({
                data: data.slice(i, i + 500),
                skipDuplicates: true,
            });
        const made = await this.prisma.bankTransaction.findMany({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                externalId: { in: data.map((d) => d.externalId) },
            },
            select: { id: true, externalId: true },
        });
        const byExt = new Map(txns.map((t) => [`qbo:${t.type}:${t.qboId}`, t]));
        await this.writeSplits(scope, made.flatMap((m) => {
            const txn = byExt.get(m.externalId);
            return txn ? [{ id: m.id, txn }] : [];
        }), ours);
        return made.length;
    }
    async writeSplits(scope, rows, ours) {
        const many = rows.filter((r) => r.txn.lines.length > 1);
        const ids = rows.map((r) => r.id);
        for (let i = 0; i < ids.length; i += 1000)
            await this.prisma.bankTransaction.deleteMany({
                where: { splitOfId: { in: ids.slice(i, i + 1000) } },
            });
        if (!many.length)
            return;
        const parents = await this.prisma.bankTransaction.findMany({
            where: { id: { in: many.map((m) => m.id) } },
            select: {
                id: true,
                statementId: true,
                position: true,
                postingDate: true,
                description: true,
                name: true,
                debitAccount: true,
                creditAccount: true,
                amount: true,
            },
        });
        const byId = new Map(parents.map((p) => [p.id, p]));
        const data = [];
        for (const { id, txn } of many) {
            const p = byId.get(id);
            if (!p)
                continue;
            const sign = Number(p.amount) < 0 ? -1 : 1;
            const bank = sign < 0 ? p.creditAccount : p.debitAccount;
            for (const l of txn.lines.slice(1)) {
                const category = ours(l.category);
                const amount = (sign * l.cents) / 100;
                data.push({
                    ...(0, scope_1.scopeWhere)(scope),
                    statementId: p.statementId,
                    position: p.position,
                    postingDate: p.postingDate,
                    description: p.description,
                    name: p.name,
                    amount: amount.toFixed(2),
                    offsetAccount: category,
                    ...(0, ledger_util_1.doubleEntry)(sign, bank, category),
                    manualEdit: true,
                    splitOfId: id,
                });
            }
        }
        for (let i = 0; i < data.length; i += 500)
            await this.prisma.bankTransaction.createMany({
                data: data.slice(i, i + 500),
            });
    }
    async deleteGone(scope, txns, since) {
        const live = new Set(txns.map((t) => qboKey(t.type, t.qboId)));
        const ours = await this.prisma.bankTransaction.findMany({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                splitOfId: null,
                statement: { source: 'QUICKBOOKS' },
                ...(since
                    ? { postingDate: { gte: new Date(`${since}T00:00:00Z`) } }
                    : {}),
            },
            select: { id: true, qboId: true, qboType: true },
        });
        const gone = ours
            .filter((r) => !r.qboId || !r.qboType || !live.has(qboKey(r.qboType, r.qboId)))
            .map((r) => r.id);
        for (let i = 0; i < gone.length; i += 1000)
            await this.prisma.bankTransaction.deleteMany({
                where: { id: { in: gone.slice(i, i + 1000) } },
            });
        return gone.length;
    }
    async recount(scope) {
        const counts = await this.prisma.bankTransaction.groupBy({
            by: ['statementId'],
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                splitOfId: null,
                statement: { source: 'QUICKBOOKS' },
            },
            _count: { _all: true },
        });
        for (const c of counts)
            await this.prisma.bankStatement.update({
                where: { id: c.statementId },
                data: { transactionCount: c._count._all },
            });
    }
};
exports.QboPullService = QboPullService;
exports.QboPullService = QboPullService = QboPullService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        qbo_import_service_1.QboImportService,
        name_memory_service_1.NameMemoryService,
        sub_names_service_1.SubNamesService,
        quickbooks_sync_service_1.QuickBooksSyncService])
], QboPullService);
const empty = () => ({
    transactions: 0,
    created: 0,
    updated: 0,
    linked: 0,
    unchanged: 0,
    deleted: 0,
    grouped: 0,
    merged: 0,
    errors: [],
});
const msg = (err) => err instanceof Error ? err.message : String(err);
function toHistory(t) {
    return {
        qboId: t.qboId,
        type: t.type,
        date: t.date,
        cents: t.cents,
        bankAccountId: t.bankAccountId,
        bankAccountName: t.bankAccountName,
        payee: t.payee?.name ?? null,
        lines: t.lines.map((l) => ({
            category: l.category,
            categoryType: l.categoryType,
            cents: l.cents,
        })),
    };
}
function toBookRow(r) {
    const d = r.postingDate ?? r.pendingDate;
    return {
        id: r.id,
        date: d ? day(d) : null,
        cents: Math.round(Number(r.amount) * 100),
        description: r.description,
        name: r.name,
        category: '',
        qboAccountId: r.statement.plaidAccount?.qboAccountId ?? null,
        accountName: r.statement.accountName,
    };
}
//# sourceMappingURL=qbo-pull.service.js.map