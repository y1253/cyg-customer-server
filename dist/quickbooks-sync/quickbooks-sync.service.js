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
var QuickBooksSyncService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.QuickBooksSyncService = exports.QBO_PULLED_HASH = void 0;
const common_1 = require("@nestjs/common");
const schedule_1 = require("@nestjs/schedule");
const chart_of_accounts_1 = require("../bookkeeping/chart-of-accounts");
const scope_1 = require("../bookkeeping/scope");
const row_takeover_1 = require("../bookkeeping/row-takeover");
const sub_name_parents_1 = require("../bookkeeping/sub-name-parents");
const tax_service_1 = require("../bookkeeping/tax.service");
const prisma_service_1 = require("../prisma/prisma.service");
const qbo_group_lock_1 = require("../bookkeeping/qbo-group-lock");
const qbo_mapping_util_1 = require("./qbo-mapping.util");
const qbo_bank_match_util_1 = require("./qbo-bank-match.util");
const qbo_deposit_util_1 = require("./qbo-deposit.util");
const qbo_push_state_1 = require("./qbo-push-state");
const qbo_relink_util_1 = require("./qbo-relink.util");
const qbo_refs_util_1 = require("./qbo-refs.util");
const qbo_system_client_1 = require("./qbo-system.client");
const MAX_PER_RUN = 150;
const DEBOUNCE_MS = 2_000;
const REFUSED_RETRY_MS = 6 * 3_600_000;
const EXISTING_DAYS = 3;
const MATCH_DAYS = 90;
const MATCH_PAGE = 1000;
const PAYEE_CACHE_MS = 2 * 60_000;
const ENTITY_TYPES = ['Vendor', 'Customer', 'Employee'];
const isEntityType = (t) => !!t && ENTITY_TYPES.includes(t);
class StopRun extends Error {
}
exports.QBO_PULLED_HASH = 'pulled';
const ROW_SELECT = {
    id: true,
    externalId: true,
    amount: true,
    postingDate: true,
    pendingDate: true,
    description: true,
    memo: true,
    name: true,
    subNameId: true,
    offsetAccount: true,
    qboId: true,
    qboType: true,
    qboHash: true,
    qboRefs: true,
    qboError: true,
    statementId: true,
    position: true,
    statement: {
        select: {
            source: true,
            accountName: true,
            plaidAccount: {
                select: { id: true, kind: true, accountName: true, qboAccountId: true },
            },
        },
    },
    splits: {
        select: {
            id: true,
            amount: true,
            offsetAccount: true,
            name: true,
            subNameId: true,
            splitRuleId: true,
            ruleSourceId: true,
        },
    },
};
const noLinkedAnswers = () => ({
    classOf: new Map(),
    fieldsOf: new Map(),
    locationOf: new Map(),
    customerOf: new Map(),
    taxCodeOf: new Map(),
});
const day = (d) => d.toISOString().slice(0, 10);
const filled = (body) => Object.fromEntries(Object.entries(body).filter(([, v]) => typeof v === 'string' ? !!v : Object.values(v).some(Boolean)));
let QuickBooksSyncService = QuickBooksSyncService_1 = class QuickBooksSyncService {
    prisma;
    client;
    tax;
    logger = new common_1.Logger(QuickBooksSyncService_1.name);
    running = new Map();
    again = new Set();
    timers = new Map();
    sweeping = false;
    refused = new Map();
    groupsSynced = new Set();
    payeeReads = new Map();
    payeeCache = new Map();
    constructor(prisma, client, tax) {
        this.prisma = prisma;
        this.client = client;
        this.tax = tax;
    }
    syncSoon(bookId) {
        clearTimeout(this.timers.get(bookId));
        this.timers.set(bookId, setTimeout(() => {
            this.timers.delete(bookId);
            void this.sync(bookId).catch(() => undefined);
        }, DEBOUNCE_MS));
    }
    onApplicationBootstrap() {
        setTimeout(() => void this.relinkConnected(), 120_000).unref();
    }
    async relinkConnected() {
        try {
            const files = await this.prisma.quickBooksAccount.findMany({
                where: { lastError: null, transferOn: null },
                select: { companyId: true },
            });
            if (!files.length)
                return;
            const books = await this.prisma.book.findMany({
                where: {
                    companyId: { in: files.map((f) => f.companyId) },
                    deletedAt: null,
                },
                select: { id: true, customerId: true, companyId: true },
            });
            for (const b of books) {
                if (!b.companyId)
                    continue;
                this.groupsSynced.add(b.id);
                await this.relinkNames({
                    customerId: b.customerId,
                    bookId: b.id,
                    companyId: b.companyId,
                });
            }
        }
        catch (err) {
            this.logger.warn(`QuickBooks boot relink failed: ${String(err)}`);
        }
    }
    async sweep() {
        if (this.sweeping)
            return;
        this.sweeping = true;
        try {
            const on = await this.prisma.quickBooksAccount.findMany({
                where: {
                    updateQuickbooks: { not: null },
                    lastError: null,
                    transferOn: null,
                },
                select: { companyId: true },
            });
            if (!on.length)
                return;
            const books = await this.prisma.book.findMany({
                where: {
                    companyId: { in: on.map((o) => o.companyId) },
                    deletedAt: null,
                },
                select: { id: true },
            });
            for (const b of books)
                await this.sync(b.id).catch(() => undefined);
        }
        finally {
            this.sweeping = false;
        }
    }
    async sync(bookId) {
        const current = this.running.get(bookId);
        if (current) {
            this.again.add(bookId);
            return current;
        }
        const run = (async () => {
            try {
                do {
                    this.again.delete(bookId);
                    await this.runBook(bookId);
                } while (this.again.has(bookId));
            }
            catch (err) {
                this.logger.warn(`book #${bookId}: QuickBooks push failed: ${String(err)}`);
            }
            finally {
                this.running.delete(bookId);
            }
        })();
        this.running.set(bookId, run);
        return run;
    }
    async forgetRows(where) {
        try {
            const rows = await this.prisma.bankTransaction.findMany({
                where: { ...where, qboId: { not: null }, companyId: { not: null } },
                select: { companyId: true, qboId: true, qboType: true },
            });
            for (const r of rows) {
                void this.client
                    .remove(r.companyId, r.qboType === 'Deposit' ? 'Deposit' : 'Purchase', r.qboId)
                    .catch((err) => this.logger.warn(`company #${r.companyId}: QuickBooks ${r.qboType} ${r.qboId} not removed: ${String(err)}`));
            }
        }
        catch (err) {
            this.logger.warn(`forgetRows failed: ${String(err)}`);
        }
    }
    async pushedPayee(scope, matchKey) {
        try {
            const key = matchKey.trim().toLowerCase();
            if (!key || !scope.companyId)
                return null;
            const rule = await this.prisma.customerNameRule.findFirst({
                where: { ...(0, scope_1.scopeWhere)(scope), matchType: 'NAME', matchKey: key },
                select: { name: true },
            });
            const names = [key, ...(rule?.name ? [rule.name] : [])];
            const row = await this.prisma.bankTransaction.findFirst({
                where: {
                    ...(0, scope_1.scopeWhere)(scope),
                    splitOfId: null,
                    qboId: { not: null },
                    name: { in: names },
                },
                select: { name: true },
                orderBy: { qboSyncedAt: 'desc' },
            });
            return row?.name ?? null;
        }
        catch (err) {
            this.logger.warn(`pushedPayee failed: ${String(err)}`);
            return null;
        }
    }
    renamePayee(scope, from, to) {
        if (!from || !to || !scope.companyId)
            return;
        if (from.trim() === to.trim())
            return;
        void this.renameNow(scope.bookId, scope.companyId, from, to)
            .catch((err) => this.logger.warn(`book #${scope.bookId}: QuickBooks rename "${from}" → "${to}" failed: ${String(err)}`))
            .finally(() => this.syncSoon(scope.bookId));
    }
    async renameNow(bookId, companyId, from, to) {
        if ((await (0, qbo_push_state_1.qboPushState)(this.prisma, companyId)) !== 'ON')
            return;
        for (const mixed of [false, true]) {
            const oldName = (0, qbo_mapping_util_1.qboPayeeName)(from, mixed);
            const newName = (0, qbo_mapping_util_1.qboPayeeName)(to, mixed);
            if (oldName === newName)
                continue;
            const found = await this.findEntity(companyId, oldName);
            if (!found)
                continue;
            const taken = await this.findEntity(companyId, newName);
            if (taken && taken.id !== found.id) {
                this.logger.log(`book #${bookId}: QuickBooks already has "${newName}" — the rows move onto it`);
                continue;
            }
            await this.client.update(companyId, found.type, found.id, {
                DisplayName: newName,
            });
            this.logger.log(`book #${bookId}: renamed QuickBooks ${found.type} ${found.id} "${oldName}" → "${newName}"`);
        }
    }
    async renameLinked(scope, target) {
        const companyId = scope.companyId;
        if (!companyId)
            return null;
        try {
            const file = await this.prisma.quickBooksAccount.findUnique({
                where: { companyId },
                select: { lastError: true, transferOn: true },
            });
            if (!file || file.transferOn)
                return null;
            const row = 'subNameId' in target
                ? await this.prisma.subName.findFirst({
                    where: { id: target.subNameId, bookId: scope.bookId },
                    select: { id: true, name: true, qboId: true, qboType: true },
                })
                : await this.prisma.ledgerName.findFirst({
                    where: { bookId: scope.bookId, name: target.name },
                    select: { id: true, name: true, qboId: true, qboType: true },
                });
            const type = row?.qboType;
            if (!row?.qboId ||
                (type !== 'Vendor' && type !== 'Customer' && type !== 'Employee'))
                return null;
            if (file.lastError)
                return {
                    renamed: false,
                    reason: 'QuickBooks needs to be reconnected — it was not renamed there.',
                };
            const wanted = (0, qbo_mapping_util_1.qboText)(row.name);
            const current = await this.displayNameOf(companyId, type, row.qboId);
            if (!current)
                return {
                    renamed: false,
                    reason: 'Its QuickBooks payee is gone or inactive — nothing was renamed there.',
                };
            const save = (linkedAs) => 'subNameId' in target
                ? this.prisma.subName.update({
                    where: { id: row.id },
                    data: { qboLinkedAs: linkedAs },
                })
                : this.prisma.ledgerName.update({
                    where: { id: row.id },
                    data: { qboLinkedAs: linkedAs },
                });
            if (current === wanted) {
                await save(wanted);
                return { renamed: true };
            }
            if (/-mix\s*$/i.test(wanted))
                return {
                    renamed: false,
                    reason: `"${wanted}" is the form QuickBooks uses for split transactions — it was not renamed there.`,
                };
            const taken = await this.findEntity(companyId, wanted);
            if (taken && taken.id !== row.qboId)
                return {
                    renamed: false,
                    reason: `QuickBooks already has a payee named "${wanted}" — it was not renamed there.`,
                };
            await this.client.renamePayee(companyId, type, row.qboId, wanted);
            await save(wanted);
            this.forgetPayees(companyId);
            this.logger.log(`book #${scope.bookId}: renamed QuickBooks ${type} ${row.qboId} "${current}" → "${wanted}"`);
            await this.renameMix(companyId, current, wanted);
            this.syncSoon(scope.bookId);
            return { renamed: true };
        }
        catch (err) {
            this.logger.warn(`book #${scope.bookId}: QuickBooks rename failed: ${String(err)}`);
            return {
                renamed: false,
                reason: err instanceof qbo_system_client_1.QboCallError
                    ? `QuickBooks refused the new name: ${err.message}`
                    : 'QuickBooks could not be reached — it was not renamed there.',
            };
        }
    }
    async renameName(scope, pushedAs, newName) {
        if (!newName)
            return null;
        const linked = await this.renameLinked(scope, { name: newName });
        if (linked)
            return linked;
        this.renamePayee(scope, pushedAs, newName);
        return null;
    }
    async displayNameOf(companyId, type, id) {
        const res = await this.client.query(companyId, `select * from ${type} where Id = ${(0, qbo_mapping_util_1.qboQuote)(id)}`);
        const list = res[type];
        const name = list?.[0]?.DisplayName;
        return typeof name === 'string' ? name : null;
    }
    async renameMix(companyId, from, to) {
        const oldMix = (0, qbo_mapping_util_1.qboPayeeName)(from, true);
        const newMix = (0, qbo_mapping_util_1.qboPayeeName)(to, true);
        if (oldMix === newMix)
            return;
        const found = await this.findEntity(companyId, oldMix);
        if (!found)
            return;
        const taken = await this.findEntity(companyId, newMix);
        if (taken && taken.id !== found.id)
            return;
        await this.client.renamePayee(companyId, found.type, found.id, newMix);
    }
    async findEntity(companyId, name) {
        for (const type of ['Vendor', 'Customer', 'Employee']) {
            const id = await this.findOne(companyId, type, `DisplayName = ${(0, qbo_mapping_util_1.qboQuote)(name)}`);
            if (id)
                return { id, type };
        }
        return null;
    }
    async runBook(bookId) {
        const book = await this.prisma.book.findUnique({
            where: { id: bookId },
            select: { customerId: true, companyId: true, deletedAt: true },
        });
        if (!book?.companyId || book.deletedAt)
            return;
        const companyId = book.companyId;
        const qbo = await this.prisma.quickBooksAccount.findUnique({
            where: { companyId },
            select: { updateQuickbooks: true, lastError: true, transferOn: true },
        });
        if (!qbo?.updateQuickbooks || qbo.lastError || qbo.transferOn)
            return;
        const scope = { customerId: book.customerId, bookId, companyId };
        let writes = 0;
        try {
            writes += await this.removeOrphans(bookId, companyId);
            const rows = await this.prisma.bankTransaction.findMany({
                where: {
                    bookId,
                    splitOfId: null,
                    externalId: { not: null },
                    OR: [
                        {
                            statement: { source: 'PLAID', status: 'DONE', deletedAt: null },
                            OR: [
                                { qboId: { not: null } },
                                { createdAt: { gte: qbo.updateQuickbooks } },
                            ],
                        },
                        {
                            statement: {
                                source: 'QUICKBOOKS',
                                status: 'DONE',
                                deletedAt: null,
                            },
                            qboId: { not: null },
                        },
                    ],
                },
                select: ROW_SELECT,
                orderBy: { id: 'asc' },
            });
            await this.syncLinkedGroups(scope);
            const subNames = await this.subNamesOf(bookId, rows);
            const linked = await this.linkedAnswers(bookId, rows);
            let cache = null;
            const newCache = async () => ({
                accounts: new Map(),
                entities: new Map(),
                types: await this.tax.typeContext(scope),
                classes: new Map(),
                locations: new Map(),
                customers: new Map(),
            });
            const tax = { ruleIds: new Set(), codes: null };
            if (linked.taxCodeOf.size) {
                cache = await newCache();
                tax.codes = await this.taxCodes(companyId, cache);
                tax.ruleIds = new Set((await this.prisma.taxAgency.findMany({
                    where: { bookId, category: null },
                    select: { id: true },
                })).map((a) => a.id));
            }
            const fresh = [];
            const retries = [];
            for (const row of rows) {
                if ((0, qbo_refs_util_1.parseQboRefs)(row.qboRefs).locked)
                    continue;
                const family = this.familyOf(row, subNames, linked, tax);
                if (!family)
                    continue;
                const hash = (0, qbo_mapping_util_1.familyHash)(family);
                if (row.qboId && row.qboHash === hash)
                    continue;
                if (row.qboId && row.qboHash === exports.QBO_PULLED_HASH) {
                    await this.prisma.bankTransaction.update({
                        where: { id: row.id },
                        data: { qboHash: hash },
                    });
                    continue;
                }
                const before = this.refused.get(row.id);
                if (before?.hash === hash) {
                    if (Date.now() - before.at >= REFUSED_RETRY_MS)
                        retries.push({ row, family, hash });
                }
                else if (row.qboError && !before)
                    retries.push({ row, family, hash });
                else
                    fresh.push({ row, family, hash });
            }
            for (const { row, family, hash } of [...fresh, ...retries]) {
                if (writes >= MAX_PER_RUN) {
                    this.again.add(bookId);
                    break;
                }
                cache ??= await newCache();
                writes++;
                await this.push(companyId, scope, row, family, hash, cache);
            }
        }
        catch (err) {
            if (err instanceof StopRun)
                return;
            throw err;
        }
        if (writes) {
            this.logger.log(`book #${bookId} (company #${companyId}): ${writes} QuickBooks write(s)`);
        }
    }
    async removeOrphans(bookId, companyId) {
        const rows = await this.prisma.bankTransaction.findMany({
            where: {
                bookId,
                qboId: { not: null },
                statement: { source: { not: 'QUICKBOOKS' } },
                OR: [
                    { statement: { deletedAt: { not: null } } },
                    { statement: { status: { not: 'DONE' } } },
                ],
            },
            select: { id: true, qboId: true, qboType: true },
            take: MAX_PER_RUN,
        });
        for (const r of rows) {
            try {
                await this.client.remove(companyId, r.qboType === 'Deposit' ? 'Deposit' : 'Purchase', r.qboId);
            }
            catch (err) {
                this.stopOn(err);
                if (!this.isNotFound(err)) {
                    await this.fail(r.id, err);
                    continue;
                }
            }
            await this.prisma.bankTransaction.update({
                where: { id: r.id },
                data: {
                    qboId: null,
                    qboType: null,
                    qboHash: null,
                    qboSyncedAt: null,
                    qboError: null,
                },
            });
        }
        return rows.length;
    }
    async subNamesOf(bookId, rows) {
        const ids = new Set();
        for (const r of rows) {
            if (r.subNameId)
                ids.add(r.subNameId);
            for (const s of r.splits)
                if (s.subNameId)
                    ids.add(s.subNameId);
        }
        if (!ids.size)
            return { names: new Map(), own: new Set() };
        const found = await this.prisma.subName.findMany({
            where: { bookId, id: { in: [...ids] } },
            select: { id: true, name: true, splitKey: true },
        });
        return {
            names: new Map(found.map((s) => [s.id, s.name])),
            own: (0, qbo_mapping_util_1.ownPayeeSubNames)(found),
        };
    }
    async ensureAccount(scope, name, type) {
        return this.ensureNow(scope, `category "${name}"`, async (cache) => {
            await this.accountId(scope.companyId, (0, qbo_mapping_util_1.qboCategoryName)(name, type !== 'INCOME'), type, cache, type !== 'INCOME');
        });
    }
    async ensureClass(scope, name) {
        return this.ensureNow(scope, `class "${name}"`, async (cache) => {
            if (!(await this.classId(scope.companyId, name, cache)))
                throw new Error('QuickBooks did not take it');
        });
    }
    async ensureNow(scope, what, run) {
        if (!scope.companyId)
            return false;
        if ((await (0, qbo_push_state_1.qboPushState)(this.prisma, scope.companyId)) !== 'ON')
            return false;
        try {
            await run({
                accounts: new Map(),
                entities: new Map(),
                types: await this.tax.typeContext(scope),
                classes: new Map(),
                locations: new Map(),
                customers: new Map(),
            });
            this.logger.log(`book #${scope.bookId}: ${what} is in QuickBooks`);
            return true;
        }
        catch (err) {
            this.logger.warn(`book #${scope.bookId}: ${what} not made in QuickBooks: ${err instanceof Error ? err.message : String(err)}`);
            return false;
        }
    }
    async relinkNames(scope) {
        if (!scope.companyId)
            return 0;
        try {
            const payees = await this.qboPayees(scope.companyId);
            this.payeeCache.set(scope.companyId, { at: Date.now(), payees });
            if (!payees.length)
                return 0;
            const [names, subs] = await Promise.all([
                this.prisma.ledgerName.findMany({
                    where: { bookId: scope.bookId },
                    select: { id: true, name: true, qboId: true, qboType: true },
                }),
                this.prisma.subName.findMany({
                    where: { bookId: scope.bookId, splitKey: '' },
                    select: { id: true, name: true, qboId: true, qboType: true },
                }),
            ]);
            const known = new Set(names.map((n) => (0, qbo_relink_util_1.relinkKey)(n.name)));
            const rowNames = await this.prisma.bankTransaction.findMany({
                where: { bookId: scope.bookId, name: { not: null }, splitOfId: null },
                distinct: ['name'],
                select: { name: true },
            });
            const extra = rowNames
                .map((r) => r.name)
                .filter((n) => !known.has((0, qbo_relink_util_1.relinkKey)(n)));
            const nameChanges = (0, qbo_relink_util_1.relinkPlan)([
                ...names,
                ...extra.map((name, i) => ({
                    id: -1 - i,
                    name,
                    qboId: null,
                    qboType: null,
                })),
            ], payees);
            const subChanges = (0, qbo_relink_util_1.relinkPlan)(subs, payees);
            for (const c of nameChanges) {
                const group = await (0, qbo_group_lock_1.groupForQboType)(this.prisma, scope, c.qboType);
                const data = {
                    qboId: c.qboId,
                    qboType: c.qboType,
                    qboLinkedAs: c.linkedAs,
                    ...(group ? { group } : {}),
                };
                const id = c.id > 0
                    ? c.id
                    : await (0, sub_name_parents_1.ledgerNameId)(this.prisma, scope, extra[-1 - c.id]);
                await this.prisma.ledgerName.update({ where: { id }, data });
            }
            for (const c of subChanges) {
                const group = await (0, qbo_group_lock_1.groupForQboType)(this.prisma, scope, c.qboType);
                await this.prisma.subName.update({
                    where: { id: c.id },
                    data: {
                        qboId: c.qboId,
                        qboType: c.qboType,
                        qboLinkedAs: c.linkedAs,
                        ...(group ? { group } : {}),
                    },
                });
            }
            const linkedNames = new Set(nameChanges.filter((c) => c.id > 0).map((c) => c.id));
            const linkedSubs = new Set(subChanges.map((c) => c.id));
            const unlinkedName = new Map();
            for (const n of names)
                if (!n.qboId && !linkedNames.has(n.id))
                    unlinkedName.set(`n:${(0, qbo_relink_util_1.relinkKey)(n.name)}`, n.id);
            const unlinked = new Set(unlinkedName.keys());
            for (const sub of subs)
                if (!sub.qboId && !linkedSubs.has(sub.id))
                    unlinked.add(`s:${sub.id}`);
            const refs = (0, qbo_relink_util_1.refLinkPlan)(await this.payeeRefRows(scope.bookId), payees, unlinked);
            for (const [owner, payee] of refs) {
                const group = await (0, qbo_group_lock_1.groupForQboType)(this.prisma, scope, payee.type);
                const data = {
                    qboId: payee.id,
                    qboType: payee.type,
                    qboLinkedAs: payee.name,
                    ...(group ? { group } : {}),
                };
                if (owner.startsWith('s:'))
                    await this.prisma.subName.update({
                        where: { id: Number(owner.slice(2)) },
                        data,
                    });
                else {
                    const id = unlinkedName.get(owner);
                    if (id)
                        await this.prisma.ledgerName.update({ where: { id }, data });
                }
            }
            const wrappers = await this.groupWrappers(scope);
            const changed = nameChanges.length + subChanges.length + refs.size;
            if (changed || wrappers)
                this.logger.log(`book #${scope.bookId}: linked ${nameChanges.length} name(s) and ${subChanges.length} sub-name(s) to their QuickBooks payee by name, ${refs.size} by their rows; ${wrappers} name(s) with sub-names took their sub-names' group`);
            return changed;
        }
        catch (err) {
            this.logger.warn(`book #${scope.bookId}: QuickBooks names not linked: ${String(err)}`);
            return 0;
        }
    }
    async payeeRefRows(bookId) {
        const rows = await this.prisma.$queryRaw `SELECT name, subNameId,
        JSON_UNQUOTE(JSON_EXTRACT(qboRefs, '$.payee.id')) AS pid,
        JSON_UNQUOTE(JSON_EXTRACT(qboRefs, '$.payee.mix')) AS mix
      FROM BankTransaction
      WHERE bookId = ${bookId} AND splitOfId IS NULL AND qboRefs IS NOT NULL
      GROUP BY name, subNameId, pid, mix`;
        const out = [];
        for (const r of rows) {
            const owner = r.subNameId
                ? `s:${r.subNameId}`
                : r.name
                    ? `n:${(0, qbo_relink_util_1.relinkKey)(r.name)}`
                    : null;
            if (!owner)
                continue;
            const pid = r.pid && r.pid !== 'null' ? r.pid : null;
            out.push({ owner, payeeId: pid, mix: r.mix === 'true' });
        }
        return out;
    }
    async groupWrappers(scope) {
        const subs = await this.prisma.subName.findMany({
            where: { bookId: scope.bookId },
            select: { nameId: true, qboType: true },
        });
        const byName = new Map();
        for (const s of subs) {
            const list = byName.get(s.nameId) ?? [];
            list.push(s.qboType);
            byName.set(s.nameId, list);
        }
        if (!byName.size)
            return 0;
        const parents = await this.prisma.ledgerName.findMany({
            where: { id: { in: [...byName.keys()] }, qboId: null },
            select: { id: true, group: true },
        });
        let changed = 0;
        for (const n of parents) {
            const type = (0, qbo_relink_util_1.wrapperQboType)(byName.get(n.id) ?? []);
            if (!type)
                continue;
            const group = await (0, qbo_group_lock_1.groupForQboType)(this.prisma, scope, type);
            if (!group || group === n.group)
                continue;
            await this.prisma.ledgerName.update({
                where: { id: n.id },
                data: { group },
            });
            changed++;
        }
        return changed;
    }
    async livePayees(companyId) {
        const hit = this.payeeCache.get(companyId);
        if (hit && Date.now() - hit.at < PAYEE_CACHE_MS)
            return hit.payees;
        const running = this.payeeReads.get(companyId);
        if (running)
            return running;
        const read = this.qboPayees(companyId)
            .then((payees) => {
            this.payeeCache.set(companyId, { at: Date.now(), payees });
            return payees;
        })
            .finally(() => this.payeeReads.delete(companyId));
        this.payeeReads.set(companyId, read);
        return read;
    }
    forgetPayees(companyId) {
        this.payeeCache.delete(companyId);
    }
    async qboPayees(companyId) {
        const out = [];
        for (const type of ['Vendor', 'Customer', 'Employee']) {
            for (let page = 0; page < 5; page++) {
                const res = await this.client.query(companyId, `select * from ${type} STARTPOSITION ${page * MATCH_PAGE + 1} MAXRESULTS ${MATCH_PAGE}`);
                const list = res[type] ?? [];
                for (const e of list) {
                    if (typeof e.Id !== 'string' || e.Active === false)
                        continue;
                    if (typeof e.DisplayName !== 'string')
                        continue;
                    out.push({
                        id: e.Id,
                        type,
                        name: e.DisplayName,
                        ...(typeof e.FullyQualifiedName === 'string' &&
                            e.FullyQualifiedName !== e.DisplayName
                            ? { fullName: e.FullyQualifiedName }
                            : {}),
                    });
                }
                if (list.length < MATCH_PAGE)
                    break;
            }
        }
        return out;
    }
    async syncLinkedGroups(scope) {
        if (this.groupsSynced.has(scope.bookId))
            return;
        this.groupsSynced.add(scope.bookId);
        await this.relinkNames(scope);
        try {
            const [names, subs] = await Promise.all([
                this.prisma.ledgerName.findMany({
                    where: { bookId: scope.bookId, qboType: { not: null } },
                    select: { id: true, group: true, qboType: true },
                }),
                this.prisma.subName.findMany({
                    where: { bookId: scope.bookId, qboType: { not: null } },
                    select: { id: true, group: true, qboType: true },
                }),
            ]);
            for (const n of names) {
                const group = await (0, qbo_group_lock_1.groupForQboType)(this.prisma, scope, n.qboType);
                if (group && group !== n.group)
                    await this.prisma.ledgerName.update({
                        where: { id: n.id },
                        data: { group },
                    });
            }
            for (const s of subs) {
                const group = await (0, qbo_group_lock_1.groupForQboType)(this.prisma, scope, s.qboType);
                if (group && group !== s.group)
                    await this.prisma.subName.update({
                        where: { id: s.id },
                        data: { group },
                    });
            }
        }
        catch (err) {
            this.logger.warn(`book #${scope.bookId}: QuickBooks groups not synced: ${String(err)}`);
        }
    }
    async taxCodes(companyId, cache) {
        if (cache.taxCodes)
            return cache.taxCodes;
        const out = new Map();
        try {
            const [codes, rates] = await Promise.all([
                this.client.query(companyId, 'select * from TaxCode MAXRESULTS 1000'),
                this.client.query(companyId, 'select * from TaxRate MAXRESULTS 1000'),
            ]);
            const rateOf = new Map();
            for (const r of rates.TaxRate ?? [])
                if (typeof r.Id === 'string')
                    rateOf.set(r.Id, Number(r.RateValue ?? 0) || 0);
            const listOf = (list) => {
                const details = list
                    ?.TaxRateDetail ?? [];
                return details.flatMap((d) => {
                    const id = d.TaxRateRef?.value;
                    const rate = id ? rateOf.get(id) : undefined;
                    return rate ? [rate] : [];
                });
            };
            for (const c of codes.TaxCode ?? []) {
                if (typeof c.Id !== 'string' || typeof c.Name !== 'string')
                    continue;
                out.set(c.Name, {
                    id: c.Id,
                    sales: listOf(c.SalesTaxRateList),
                    purchase: listOf(c.PurchaseTaxRateList),
                });
            }
        }
        catch (err) {
            this.stopOn(err);
            this.logger.warn(`company #${companyId}: QuickBooks tax codes not read: ${err instanceof Error ? err.message : String(err)}`);
        }
        cache.taxCodes = out;
        return out;
    }
    async linkedAnswers(bookId, rows) {
        const out = noLinkedAnswers();
        if (!rows.length)
            return out;
        const columns = await this.prisma.customColumn.findMany({
            where: { bookId, deletedAt: null, qboKind: { not: null } },
            select: { id: true, qboKind: true, qboRef: true },
        });
        if (!columns.length)
            return out;
        const byId = new Map(columns.map((c) => [c.id, c]));
        const ids = rows.flatMap((r) => [r.id, ...r.splits.map((s) => s.id)]);
        for (let i = 0; i < ids.length; i += 1000) {
            const answers = await this.prisma.customColumnAnswer.findMany({
                where: {
                    customColumnId: { in: [...byId.keys()] },
                    transactionId: { in: ids.slice(i, i + 1000) },
                },
                select: {
                    customColumnId: true,
                    transactionId: true,
                    value: true,
                    dropDown: { select: { label: true, deletedAt: true } },
                },
            });
            for (const a of answers) {
                const col = byId.get(a.customColumnId);
                if (!col)
                    continue;
                const value = (a.dropDown && !a.dropDown.deletedAt
                    ? a.dropDown.label
                    : (a.value ?? '')).trim();
                if (!value)
                    continue;
                if (col.qboKind === 'CLASS') {
                    out.classOf.set(a.transactionId, value);
                }
                else if (col.qboKind === 'LOCATION') {
                    out.locationOf.set(a.transactionId, value);
                }
                else if (col.qboKind === 'CUSTOMER') {
                    out.customerOf.set(a.transactionId, value);
                }
                else if (col.qboKind === 'TAXCODE') {
                    out.taxCodeOf.set(a.transactionId, value);
                }
                else if (col.qboKind === 'FIELD' && col.qboRef) {
                    const list = out.fieldsOf.get(a.transactionId) ?? [];
                    list.push({ ref: col.qboRef, value });
                    out.fieldsOf.set(a.transactionId, list);
                }
            }
        }
        for (const list of out.fieldsOf.values())
            list.sort((x, y) => x.ref.localeCompare(y.ref));
        return out;
    }
    familyOf(row, subNames = { names: new Map(), own: new Set() }, linked = noLinkedAnswers(), tax = { ruleIds: new Set(), codes: null }) {
        const bank = (0, qbo_refs_util_1.parseQboRefs)(row.qboRefs).bank;
        const account = row.statement.plaidAccount
            ? {
                id: row.statement.plaidAccount.id,
                kind: row.statement.plaidAccount.kind,
            }
            : bank
                ? { id: 0, kind: bank.kind }
                : null;
        const date = row.postingDate ?? row.pendingDate;
        const amount = Number(row.amount);
        if (!account || !date || !row.externalId || !amount)
            return null;
        const label = (subNameId, name) => (subNameId ? subNames.names.get(subNameId) : null) ??
            (name && name !== row.name ? name : null);
        const moneyIn = amount > 0 && account.kind !== 'CREDIT_CARD';
        const codeOf = (id) => {
            const code = linked.taxCodeOf.get(id) ?? linked.taxCodeOf.get(row.id);
            const found = code ? tax.codes?.get(code) : undefined;
            if (!code || !found)
                return null;
            const mine = moneyIn ? found.sales : found.purchase;
            const other = moneyIn ? found.purchase : found.sales;
            return mine.length || !other.length ? code : null;
        };
        const plain = row.splits.map((s) => ({ ...s, amount: Number(s.amount) }));
        const build = (splits, withTax) => (0, qbo_mapping_util_1.familyLines)({
            amount,
            category: row.offsetAccount,
            description: label(row.subNameId, null),
            className: linked.classOf.get(row.id) ?? null,
            customerName: linked.customerOf.get(row.id) ?? null,
            taxCode: withTax ? codeOf(row.id) : null,
        }, splits.map((s) => ({
            amount: s.amount,
            category: s.offsetAccount,
            description: label(s.subNameId, s.name),
            className: linked.classOf.get(s.id) ?? null,
            customerName: linked.customerOf.get(s.id) ?? null,
            taxCode: withTax ? codeOf(s.id) : null,
        })));
        const untaxed = build(plain, false);
        let lines = untaxed;
        if (tax.codes && linked.taxCodeOf.size) {
            const taxedLines = build((0, qbo_mapping_util_1.foldTaxSplits)(plain, tax.ruleIds, (sourceId) => !!codeOf(sourceId)), true);
            if (taxedLines.some((l) => l.taxCode))
                lines = taxedLines;
        }
        const subName = row.subNameId && subNames.own.has(row.subNameId)
            ? (subNames.names.get(row.subNameId) ?? null)
            : null;
        const name = (0, qbo_mapping_util_1.qboPayeeOf)(row.name, subName, lines);
        const mix = !!name && new Set(lines.map((l) => l.category)).size > 1;
        return {
            rowId: row.id,
            externalId: row.externalId,
            date: day(date),
            cents: Math.round(amount * 100),
            name,
            description: row.description,
            ...(row.memo?.trim() ? { memo: row.memo.trim() } : {}),
            kind: account.kind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK',
            plaidAccountId: account.id,
            lines,
            ...(lines !== untaxed ? { untaxedLines: untaxed } : {}),
            link: !name || mix
                ? null
                : subName && row.subNameId
                    ? { subNameId: row.subNameId }
                    : { name: row.name },
            ...(linked.fieldsOf.get(row.id)?.length
                ? { fields: linked.fieldsOf.get(row.id) }
                : {}),
            ...(linked.locationOf.get(row.id)
                ? { location: linked.locationOf.get(row.id) }
                : {}),
        };
    }
    async push(companyId, scope, row, family, hash, cache) {
        const type = (0, qbo_mapping_util_1.qboTypeOf)(family);
        try {
            if (await this.takeExisting(companyId, scope, row, cache))
                return;
            const { refs, stored } = await this.refsFor(companyId, scope, row, family, cache);
            let id = row.qboId;
            if (id && row.qboType !== type) {
                await this.removeQuietly(companyId, row.qboType, id);
                id = null;
            }
            const omit = {};
            const hasClass = !!refs.classIds?.size;
            const hasLocation = !!refs.departmentId;
            const hasCustomer = !!refs.customerIds?.size;
            const hasTax = !!family.untaxedLines;
            let total = null;
            for (;;) {
                try {
                    const done = await this.write(companyId, type, id, (0, qbo_mapping_util_1.qboBody)(family, refs, omit));
                    id = done.id;
                    total = done.total;
                    break;
                }
                catch (err) {
                    this.stopOn(err);
                    const message = err instanceof Error ? err.message : String(err);
                    if (!omit.taxes && hasTax && /tax/i.test(message)) {
                        omit.taxes = true;
                    }
                    else if (!omit.fields &&
                        family.fields?.length &&
                        /custom ?field/i.test(message)) {
                        omit.fields = true;
                    }
                    else if (!omit.classes && hasClass && /class/i.test(message)) {
                        omit.classes = true;
                    }
                    else if (!omit.locations &&
                        hasLocation &&
                        /department|location/i.test(message)) {
                        omit.locations = true;
                    }
                    else if (!omit.customers &&
                        hasCustomer &&
                        /customer|project/i.test(message)) {
                        omit.customers = true;
                    }
                    else {
                        throw err;
                    }
                    this.logger.warn(`row #${row.id}: QuickBooks refused part of it (${message}) — sending it without ${[
                        omit.taxes && 'the tax codes',
                        omit.fields && 'the custom fields',
                        omit.classes && 'the class',
                        omit.locations && 'the location',
                        omit.customers && 'the customer',
                    ]
                        .filter(Boolean)
                        .join(', ')}`);
                }
            }
            const bank = Math.abs(family.cents);
            const off = total !== null && Math.abs(Math.round(total * 100) - bank) > 1
                ? `QuickBooks total ${total.toFixed(2)} ≠ bank amount ${(bank / 100).toFixed(2)}`
                : null;
            if (off)
                this.logger.warn(`row #${row.id}: ${off}`);
            await this.prisma.bankTransaction.update({
                where: { id: row.id },
                data: {
                    qboId: id,
                    qboType: type,
                    qboHash: hash,
                    qboSyncedAt: new Date(),
                    qboError: off,
                    qboRefs: stored,
                },
            });
            this.refused.delete(row.id);
        }
        catch (err) {
            this.stopOn(err);
            if (!(err instanceof qbo_system_client_1.QboCallError) ||
                (err.status < 500 && err.status !== 429))
                this.refused.set(row.id, { hash, at: Date.now() });
            await this.fail(row.id, err);
        }
    }
    async takeExisting(companyId, scope, row, cache) {
        const account = row.statement.plaidAccount;
        const date = row.postingDate ?? row.pendingDate;
        if (row.qboId || !account || !row.externalId || !date)
            return false;
        const bankId = await this.bankAccountId(companyId, scope, row, cache);
        const span = EXISTING_DAYS * 86_400_000;
        const same = await this.prisma.bankTransaction.findMany({
            where: {
                bookId: scope.bookId,
                splitOfId: null,
                qboId: { not: null },
                amount: row.amount,
                postingDate: {
                    gte: new Date(date.getTime() - span),
                    lte: new Date(date.getTime() + span),
                },
                statement: { source: 'QUICKBOOKS', deletedAt: null },
            },
            select: { id: true, postingDate: true, qboId: true, qboRefs: true },
            orderBy: { id: 'asc' },
        });
        const apart = (r) => Math.abs((r.postingDate?.getTime() ?? 0) - date.getTime());
        const [found] = same
            .filter((r) => (0, qbo_refs_util_1.parseQboRefs)(r.qboRefs).bank?.id === bankId)
            .sort((a, b) => apart(a) - apart(b));
        if (!found)
            return false;
        await this.prisma.$transaction((tx) => (0, row_takeover_1.takeOverRow)(tx, found.id, {
            externalId: row.externalId,
            statementId: row.statementId,
            accountName: row.statement.accountName ?? account.accountName,
            position: row.position,
            postingDate: row.postingDate,
            pendingDate: row.pendingDate,
            description: row.description,
        }, { dropId: row.id, data: { qboHash: exports.QBO_PULLED_HASH } }));
        this.logger.log(`book #${scope.bookId}: bank row #${row.id} is already in QuickBooks (${found.qboId}) — linked, not added`);
        return true;
    }
    async write(companyId, type, id, body) {
        const totalOf = (res) => {
            const t = res?.[type]?.TotalAmt;
            return typeof t === 'number' ? t : null;
        };
        if (id) {
            try {
                if (type === 'Deposit') {
                    const live = await this.liveDeposit(companyId, id);
                    if (live) {
                        if (!(0, qbo_deposit_util_1.depositUpdatesOn)())
                            throw new Error(qbo_deposit_util_1.DEPOSIT_UPDATES_HELD);
                        const problem = (0, qbo_deposit_util_1.depositProblem)(live);
                        if (problem)
                            throw new Error(problem);
                        const next = (0, qbo_deposit_util_1.depositUpdate)(live, body);
                        const res = await this.client.update(companyId, type, id, next.body, next.full);
                        return { id, total: totalOf(res) };
                    }
                    throw new qbo_system_client_1.QboCallError(400, 'Object not found');
                }
                const res = await this.client.update(companyId, type, id, body);
                return { id, total: totalOf(res) };
            }
            catch (err) {
                this.stopOn(err);
                if (!this.isNotFound(err))
                    throw err;
            }
        }
        const res = await this.client.create(companyId, type, body);
        const made = res[type]?.Id ?? null;
        if (!made)
            throw new Error(`QuickBooks did not return the new ${type}'s id`);
        return { id: made, total: totalOf(res) };
    }
    async liveDeposit(companyId, id) {
        const res = await this.client.query(companyId, `select * from Deposit where Id = ${(0, qbo_mapping_util_1.qboQuote)(id)}`);
        return res.Deposit?.[0] ?? null;
    }
    async classId(companyId, name, cache) {
        if (cache.classes.has(name))
            return cache.classes.get(name) ?? null;
        let id = null;
        try {
            id = await this.findOne(companyId, 'Class', `FullyQualifiedName = ${(0, qbo_mapping_util_1.qboQuote)(name)}`);
            if (!id && !name.includes(':')) {
                id = await this.created(companyId, 'Class', {
                    Name: name.slice(0, 100),
                });
            }
        }
        catch (err) {
            this.stopOn(err);
            this.logger.warn(`company #${companyId}: QuickBooks class "${name}" not found or made: ${err instanceof Error ? err.message : String(err)}`);
        }
        cache.classes.set(name, id);
        return id;
    }
    async listId(companyId, entity, name, cache) {
        if (cache.has(name))
            return cache.get(name) ?? null;
        let id = null;
        try {
            id =
                entity === 'Department'
                    ? await this.findOne(companyId, 'Department', `FullyQualifiedName = ${(0, qbo_mapping_util_1.qboQuote)(name)}`)
                    : ((await this.findOne(companyId, 'Customer', `DisplayName = ${(0, qbo_mapping_util_1.qboQuote)(name)}`)) ??
                        (name.includes(':')
                            ? await this.findOne(companyId, 'Customer', `FullyQualifiedName = ${(0, qbo_mapping_util_1.qboQuote)(name)}`)
                            : null));
            if (!id && entity === 'Department' && !name.includes(':')) {
                id = await this.created(companyId, 'Department', {
                    Name: name.slice(0, 100),
                });
            }
            if (!id && entity === 'Customer')
                this.logger.warn(`company #${companyId}: QuickBooks has no customer "${name}" — lines sent without it`);
        }
        catch (err) {
            this.stopOn(err);
            this.logger.warn(`company #${companyId}: QuickBooks ${entity === 'Department' ? 'location' : 'customer'} "${name}" not found or made: ${err instanceof Error ? err.message : String(err)}`);
        }
        cache.set(name, id);
        return id;
    }
    async refsFor(companyId, scope, row, family, cache) {
        const moneyOut = family.cents < 0;
        const before = (0, qbo_refs_util_1.parseQboRefs)(row.qboRefs);
        const stored = { payee: null, accounts: {} };
        if (before.bank && (row.qboId || !row.statement.plaidAccount))
            stored.bank = before.bank;
        const accountIds = new Map();
        let live = null;
        for (const line of [...family.lines, ...(family.untaxedLines ?? [])]) {
            const name = (0, qbo_mapping_util_1.qboCategoryName)(line.category, moneyOut);
            if (!name || line.category in stored.accounts)
                continue;
            let id = null;
            if (before.accounts[line.category]) {
                cache.qboAccounts ??= await this.qboAccounts(companyId);
                live ??= new Set(cache.qboAccounts.map((a) => a.id));
                id = (0, qbo_refs_util_1.reusableAccount)(before, line.category, live);
            }
            id ??=
                accountIds.get(name) ??
                    (await this.accountId(companyId, name, (0, chart_of_accounts_1.typeFor)(line.category, cache.types), cache, moneyOut));
            stored.accounts[line.category] = id;
            if (!accountIds.has(name))
                accountIds.set(name, id);
        }
        const classIds = new Map();
        for (const line of family.lines) {
            if (!line.className || classIds.has(line.className))
                continue;
            const id = await this.classId(companyId, line.className, cache);
            if (id)
                classIds.set(line.className, id);
        }
        const customerIds = new Map();
        if ((0, qbo_mapping_util_1.qboTypeOf)(family) === 'Purchase') {
            for (const line of family.lines) {
                if (!line.customerName || customerIds.has(line.customerName))
                    continue;
                const id = await this.listId(companyId, 'Customer', line.customerName, cache.customers);
                if (id)
                    customerIds.set(line.customerName, id);
            }
        }
        const departmentId = family.location
            ? await this.listId(companyId, 'Department', family.location, cache.locations)
            : null;
        const taxCodes = new Map();
        if (family.untaxedLines) {
            const codes = await this.taxCodes(companyId, cache);
            const deposit = (0, qbo_mapping_util_1.qboTypeOf)(family) === 'Deposit';
            for (const line of family.lines) {
                const code = line.taxCode ? codes.get(line.taxCode) : undefined;
                if (code)
                    taxCodes.set(line.taxCode, {
                        id: code.id,
                        rates: deposit ? code.sales : code.purchase,
                    });
            }
        }
        const payeeKey = {
            name: row.name,
            subNameId: row.subNameId,
            mix: !!family.name && new Set(family.lines.map((l) => l.category)).size > 1,
        };
        const entity = family.name
            ? ((0, qbo_refs_util_1.reusablePayee)(before, payeeKey) ??
                (await this.entityFor(companyId, scope, family.name, moneyOut, cache, family.link ?? null)))
            : null;
        if (entity)
            stored.payee = { ...payeeKey, ...entity };
        return {
            refs: {
                departmentId,
                customerIds,
                taxCodes,
                bankAccountId: await this.bankAccountId(companyId, scope, row, cache),
                entity,
                accountIds,
                classIds,
            },
            stored,
        };
    }
    async accountId(companyId, name, type, cache, moneyOut) {
        const known = cache.accounts.get(name);
        if (known)
            return known;
        cache.qboAccounts ??= await this.qboAccounts(companyId);
        const picked = (0, qbo_mapping_util_1.pickQboAccount)(name, cache.qboAccounts, moneyOut);
        if (picked &&
            picked.name.trim().toLowerCase() !== name.trim().toLowerCase())
            this.logger.log(`company #${companyId}: category "${name}" → QuickBooks account ${picked.id} "${picked.fqn}"`);
        let id = picked?.id ?? null;
        if (!id && /\(deleted\)\s*$/i.test(name))
            throw new Error(`"${name}" is an inactive QuickBooks account — make it active there, or move these rows to another category`);
        if (!id) {
            const created = (0, qbo_mapping_util_1.qboAccountType)(name, type);
            id = await this.created(companyId, 'Account', {
                Name: name,
                ...created,
            });
            cache.qboAccounts.push({
                id,
                name,
                fqn: name,
                type: created.AccountType,
            });
        }
        cache.accounts.set(name, id);
        return id;
    }
    async qboAccounts(companyId) {
        const out = [];
        for (let page = 0; page < 5; page++) {
            const res = await this.client.query(companyId, `select * from Account STARTPOSITION ${page * MATCH_PAGE + 1} MAXRESULTS ${MATCH_PAGE}`);
            const list = res.Account ?? [];
            for (const a of list) {
                if (typeof a.Id !== 'string' || a.Active === false)
                    continue;
                const name = typeof a.Name === 'string' ? a.Name : '';
                out.push({
                    id: a.Id,
                    name,
                    fqn: typeof a.FullyQualifiedName === 'string'
                        ? a.FullyQualifiedName
                        : name,
                    type: typeof a.AccountType === 'string' ? a.AccountType : '',
                });
            }
            if (list.length < MATCH_PAGE)
                break;
        }
        return out;
    }
    async bankAccountId(companyId, scope, row, cache) {
        const account = row.statement.plaidAccount;
        const bank = (0, qbo_refs_util_1.parseQboRefs)(row.qboRefs).bank;
        if (account && row.qboId && bank)
            return bank.id;
        if (!account) {
            if (!bank)
                throw new Error('No QuickBooks bank account for this row');
            return bank.id;
        }
        if (account.qboAccountId)
            return account.qboAccountId;
        const name = (0, qbo_mapping_util_1.qboText)(account.accountName) || `Bank account ${account.id}`;
        const id = (await this.matchBankAccount(companyId, scope, account.id, cache)) ??
            (await this.findOne(companyId, 'Account', `Name = ${(0, qbo_mapping_util_1.qboQuote)(name)}`)) ??
            (await this.created(companyId, 'Account', {
                Name: name,
                AccountType: account.kind === 'CREDIT_CARD' ? 'Credit Card' : 'Bank',
            }));
        await this.prisma.plaidAccount.update({
            where: { id: account.id },
            data: { qboAccountId: id },
        });
        row.statement.plaidAccount.qboAccountId = id;
        return id;
    }
    async matchBankAccount(companyId, scope, plaidAccountId, cache) {
        try {
            const plaid = await this.prisma.plaidAccount.findUnique({
                where: { id: plaidAccountId },
                select: {
                    accountName: true,
                    mask: true,
                    kind: true,
                    item: { select: { institutionName: true } },
                },
            });
            if (!plaid)
                return null;
            cache.bankAccounts ??= await this.qboBankAccounts(companyId);
            const taken = new Set((await this.prisma.plaidAccount.findMany({
                where: {
                    qboAccountId: { not: null },
                    shared: true,
                    item: { bookId: scope.bookId, deletedAt: null },
                    id: { not: plaidAccountId },
                },
                select: { qboAccountId: true },
            })).map((a) => a.qboAccountId));
            const ours = {
                accountName: plaid.accountName,
                mask: plaid.mask,
                institution: plaid.item.institutionName,
                kind: plaid.kind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK',
            };
            const candidates = (0, qbo_bank_match_util_1.candidatesFor)(ours, cache.bankAccounts.filter((a) => !taken.has(a.id)));
            if (!candidates.length)
                return null;
            const since = new Date(Date.now() - MATCH_DAYS * 86_400_000);
            const ourRows = (await this.prisma.bankTransaction.findMany({
                where: {
                    splitOfId: null,
                    statement: { plaidAccountId, deletedAt: null },
                    OR: [
                        { postingDate: { gte: since } },
                        { pendingDate: { gte: since } },
                    ],
                },
                select: { amount: true, postingDate: true, pendingDate: true },
            })).flatMap((r) => {
                const d = r.postingDate ?? r.pendingDate;
                return d
                    ? [{ date: day(d), cents: Math.round(Number(r.amount) * 100) }]
                    : [];
            });
            cache.recent ??= await this.recentQboTxns(companyId, day(since));
            for (const { account, score } of candidates) {
                const theirs = cache.recent.get(account.id) ?? [];
                const v = (0, qbo_bank_match_util_1.verifyMatch)(ourRows, theirs);
                if ((0, qbo_bank_match_util_1.acceptMatch)(score, v, theirs.length)) {
                    this.logger.log(`company #${companyId}: Plaid account #${plaidAccountId} (${plaid.accountName}) is QuickBooks account ${account.id} "${account.name}" (name score ${score}, ${v.matched} of ${v.compared} transactions found)`);
                    return account.id;
                }
            }
            this.logger.log(`company #${companyId}: no QuickBooks account matched ${plaid.accountName} (checked ${candidates.map((c) => `"${c.account.name}"`).join(', ')})`);
            return null;
        }
        catch (err) {
            this.stopOn(err);
            this.logger.warn(`company #${companyId}: QuickBooks account match failed: ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
    bankAccountChoices(companyId) {
        return this.qboBankAccounts(companyId);
    }
    async createBankAccount(companyId, name, type) {
        const res = await this.client.createBankAccount(companyId, name, type);
        const id = res.Account?.Id;
        if (!id)
            throw new Error("QuickBooks did not return the new account's id");
        this.logger.log(`company #${companyId}: created QuickBooks ${type} account ${id} "${name}" (picked by staff)`);
        return id;
    }
    async setBankAccount(account, qboAccountId, options = {}) {
        const kind = account.kind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK';
        const all = [account, ...(options.earlier ?? [])];
        if (options.moveSent && qboAccountId) {
            await this.prisma.$transaction(async (tx) => {
                for (const a of all) {
                    await tx.$executeRaw `
            UPDATE BankTransaction t
            JOIN BankStatement s ON s.id = t.statementId
            SET t.qboRefs = JSON_REMOVE(t.qboRefs, '$.bank'), t.qboHash = NULL
            WHERE s.plaidAccountId = ${a.id}
              AND s.deletedAt IS NULL
              AND t.qboId IS NOT NULL
              AND COALESCE(
                JSON_UNQUOTE(JSON_EXTRACT(t.qboRefs, '$.bank.id')),
                ${a.qboAccountId ?? ''}) <> ${qboAccountId}`;
                    await tx.plaidAccount.update({
                        where: { id: a.id },
                        data: { qboAccountId },
                    });
                }
            });
            return;
        }
        if (account.qboAccountId === qboAccountId)
            return;
        await this.prisma.$transaction(async (tx) => {
            for (const a of all) {
                if (!a.qboAccountId || a.qboAccountId === qboAccountId)
                    continue;
                await tx.$executeRaw `
          UPDATE BankTransaction t
          JOIN BankStatement s ON s.id = t.statementId
          SET t.qboRefs = JSON_SET(
            IF(JSON_TYPE(t.qboRefs) = 'OBJECT', t.qboRefs,
               JSON_OBJECT('payee', NULL, 'accounts', JSON_OBJECT())),
            '$.bank', JSON_OBJECT('id', ${a.qboAccountId}, 'kind', ${kind}))
          WHERE s.plaidAccountId = ${a.id}
            AND t.qboId IS NOT NULL
            AND (t.qboRefs IS NULL OR JSON_EXTRACT(t.qboRefs, '$.bank') IS NULL)`;
            }
            await tx.plaidAccount.update({
                where: { id: account.id },
                data: { qboAccountId },
            });
        });
    }
    async sentByBankAccount(accountIds) {
        const out = {};
        for (const id of accountIds) {
            const rows = await this.prisma.$queryRaw `SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(t.qboRefs, '$.bank.id')), a.qboAccountId) AS bank,
          COUNT(*) AS n
        FROM BankTransaction t
        JOIN BankStatement s ON s.id = t.statementId
        JOIN PlaidAccount a ON a.id = s.plaidAccountId
        WHERE a.id = ${id} AND s.deletedAt IS NULL
          AND t.splitOfId IS NULL AND t.qboId IS NOT NULL
        GROUP BY bank`;
            for (const r of rows)
                if (r.bank)
                    out[r.bank] = (out[r.bank] ?? 0) + Number(r.n);
        }
        return out;
    }
    async separatePayee(scope, payee, subs, history) {
        const companyId = scope.companyId;
        const made = [];
        for (const sub of subs) {
            const name = (0, qbo_mapping_util_1.qboText)(sub.name);
            if (!name || (0, qbo_relink_util_1.relinkKey)(name) === (0, qbo_relink_util_1.relinkKey)(payee.name))
                continue;
            const entity = (await this.findEntity(companyId, name)) ?? {
                id: await this.created(companyId, payee.type, { DisplayName: name }),
                type: payee.type,
            };
            made.push({ sub, entity });
        }
        let moved = 0;
        let locked = 0;
        for (const { sub, entity } of made) {
            const rows = await this.prisma.bankTransaction.findMany({
                where: {
                    bookId: scope.bookId,
                    subNameId: sub.id,
                    splitOfId: null,
                    qboId: { not: null },
                },
                select: { id: true, name: true, subNameId: true, qboRefs: true },
            });
            for (const row of rows) {
                const refs = (0, qbo_refs_util_1.parseQboRefs)(row.qboRefs);
                if (refs.payee?.mix)
                    continue;
                if (refs.payee && refs.payee.id !== payee.id)
                    continue;
                if (history === 'NEW') {
                    const next = refs.payee
                        ? (0, qbo_refs_util_1.rekeyPayee)(refs, row)
                        : {
                            ...refs,
                            payee: {
                                name: row.name,
                                subNameId: row.subNameId,
                                mix: false,
                                id: payee.id,
                                type: payee.type,
                            },
                        };
                    if (next)
                        await this.prisma.bankTransaction.update({
                            where: { id: row.id },
                            data: { qboRefs: next },
                        });
                    continue;
                }
                if (refs.locked) {
                    locked++;
                    continue;
                }
                await this.prisma.bankTransaction.update({
                    where: { id: row.id },
                    data: {
                        qboRefs: {
                            ...refs,
                            payee: null,
                        },
                        qboHash: null,
                    },
                });
                this.refused.delete(row.id);
                moved++;
            }
            await this.saveLink(scope, { subNameId: sub.id }, entity, sub.name);
        }
        this.forgetPayees(companyId);
        this.logger.log(`book #${scope.bookId}: QuickBooks "${payee.name}" separated into ${made.map((m) => `"${m.sub.name}"`).join(', ')} (${history}: ${moved} to move, ${locked} locked)`);
        this.syncSoon(scope.bookId);
        return { names: made.map((m) => m.sub.name), moved, locked };
    }
    async qboBankAccounts(companyId) {
        const out = [];
        for (const type of ['Bank', 'Credit Card']) {
            const res = await this.client.query(companyId, `select * from Account where AccountType = ${(0, qbo_mapping_util_1.qboQuote)(type)} MAXRESULTS ${MATCH_PAGE}`);
            for (const a of res.Account ?? []) {
                if (typeof a.Id !== 'string' || a.Active === false)
                    continue;
                out.push({
                    id: a.Id,
                    name: typeof a.Name === 'string' ? a.Name : '',
                    acctNum: typeof a.AcctNum === 'string' ? a.AcctNum : null,
                    type,
                });
            }
        }
        return out;
    }
    async recentQboTxns(companyId, since) {
        const out = new Map();
        const add = (account, date, cents) => {
            const id = account?.value;
            if (!id || typeof date !== 'string' || !cents)
                return;
            const list = out.get(id) ?? [];
            list.push({ date: date.slice(0, 10), cents });
            out.set(id, list);
        };
        for (const type of ['Purchase', 'Deposit']) {
            for (let page = 0; page < 10; page++) {
                const res = await this.client.query(companyId, `select * from ${type} where TxnDate >= ${(0, qbo_mapping_util_1.qboQuote)(since)} STARTPOSITION ${page * MATCH_PAGE + 1} MAXRESULTS ${MATCH_PAGE}`);
                const list = res[type] ?? [];
                for (const t of list) {
                    const total = Math.round(Math.abs(Number(t.TotalAmt ?? 0)) * 100);
                    if (type === 'Purchase') {
                        add(t.AccountRef, t.TxnDate, t.Credit === true ? total : -total);
                    }
                    else {
                        add(t.DepositToAccountRef, t.TxnDate, total);
                    }
                }
                if (list.length < MATCH_PAGE)
                    break;
            }
        }
        return out;
    }
    async entityFor(companyId, scope, name, moneyOut, cache, link = null) {
        const known = cache.entities.get(name);
        if (known)
            return known;
        const ours = link ? await this.linkOf(scope, link) : null;
        let entity = null;
        if (ours?.qboId && isEntityType(ours.qboType)) {
            const found = await this.entityById(companyId, ours.qboType, ours.qboId);
            if (found) {
                entity = { id: ours.qboId, type: ours.qboType };
                if (found.DisplayName !== name &&
                    (ours.linkedAs === null || ours.linkedAs !== name)) {
                    if (await this.renameEntity(companyId, entity, found.DisplayName, name))
                        if (link)
                            await this.saveLink(scope, link, entity, name);
                }
            }
        }
        entity ??= await this.findEntity(companyId, name);
        if (!entity) {
            const type = (0, qbo_mapping_util_1.qboEntityTypeFor)(ours?.group, moneyOut);
            entity = {
                id: await this.created(companyId, type, {
                    DisplayName: name,
                    ...filled((0, qbo_mapping_util_1.qboProfileBody)(type, ours?.fields ?? [])),
                }),
                type,
            };
        }
        else if (ours && ours.qboId !== entity.id && ours.fields.length) {
            await this.sendProfile(companyId, entity, ours, null).catch((err) => this.logger.warn(`company #${companyId}: profile of "${name}" not sent: ${String(err)}`));
        }
        if (link && (ours?.qboId !== entity.id || ours?.qboType !== entity.type)) {
            await this.saveLink(scope, link, entity, name);
        }
        cache.entities.set(name, entity);
        return entity;
    }
    async linkOf(scope, link) {
        if ('subNameId' in link) {
            const sub = await this.prisma.subName.findFirst({
                where: { id: link.subNameId, bookId: scope.bookId },
                select: {
                    name: true,
                    qboId: true,
                    qboType: true,
                    qboLinkedAs: true,
                    fields: true,
                    group: true,
                    nameId: true,
                },
            });
            if (!sub)
                return null;
            const parent = sub.group
                ? null
                : await this.prisma.ledgerName.findFirst({
                    where: { id: sub.nameId },
                    select: { group: true },
                });
            return {
                name: sub.name,
                qboId: sub.qboId,
                qboType: sub.qboType,
                linkedAs: sub.qboLinkedAs,
                fields: (0, tax_service_1.parseNameFields)(sub.fields),
                group: sub.group ?? parent?.group ?? null,
            };
        }
        const row = await this.prisma.ledgerName.findFirst({
            where: { ...(0, scope_1.scopeWhere)(scope), name: link.name },
            select: {
                qboId: true,
                qboType: true,
                qboLinkedAs: true,
                fields: true,
                group: true,
            },
        });
        return {
            name: link.name,
            qboId: row?.qboId ?? null,
            qboType: row?.qboType ?? null,
            linkedAs: row?.qboLinkedAs ?? null,
            fields: (0, tax_service_1.parseNameFields)(row?.fields),
            group: row?.group ?? null,
        };
    }
    async saveLink(scope, link, entity, linkedAs) {
        const group = await (0, qbo_group_lock_1.groupForQboType)(this.prisma, scope, entity.type);
        const data = {
            qboId: entity.id,
            qboType: entity.type,
            qboLinkedAs: linkedAs,
            ...(group ? { group } : {}),
        };
        if ('subNameId' in link) {
            await this.prisma.subName.updateMany({
                where: { id: link.subNameId, bookId: scope.bookId },
                data,
            });
            return;
        }
        await this.prisma.ledgerName.update({
            where: { id: await (0, sub_name_parents_1.ledgerNameId)(this.prisma, scope, link.name) },
            data,
        });
    }
    async entityById(companyId, type, id) {
        const res = await this.client.query(companyId, `select * from ${type} where Id = ${(0, qbo_mapping_util_1.qboQuote)(id)}`);
        const found = res[type]?.[0];
        return found && found.Active !== false ? found : null;
    }
    async renameEntity(companyId, entity, from, name) {
        if (typeof from === 'string' && !(0, qbo_mapping_util_1.mayRenamePayee)(from, name))
            return false;
        try {
            await this.client.update(companyId, entity.type, entity.id, {
                DisplayName: name,
            });
            this.logger.log(`company #${companyId}: renamed QuickBooks ${entity.type} ${entity.id} to "${name}"`);
            return true;
        }
        catch (err) {
            this.stopOn(err);
            this.logger.warn(`company #${companyId}: QuickBooks ${entity.type} ${entity.id} not renamed to "${name}": ${String(err)}`);
            return false;
        }
    }
    async sendProfile(companyId, entity, ours, current) {
        const found = current ?? (await this.entityById(companyId, entity.type, entity.id));
        if (!found)
            return false;
        const body = (0, qbo_mapping_util_1.qboProfileBody)(entity.type, ours.fields);
        if ((0, qbo_mapping_util_1.qboProfileSame)(found, body))
            return false;
        await this.client.update(companyId, entity.type, entity.id, body);
        this.logger.log(`company #${companyId}: profile of "${ours.name}" sent to QuickBooks ${entity.type} ${entity.id}`);
        return true;
    }
    pushProfileSoon(scope, link) {
        if (!scope.companyId)
            return;
        const companyId = scope.companyId;
        void this.pushProfile(companyId, scope, link).catch((err) => this.logger.warn(`book #${scope.bookId}: QuickBooks profile not sent: ${String(err)}`));
    }
    async pushProfile(companyId, scope, link) {
        if ((await (0, qbo_push_state_1.qboPushState)(this.prisma, companyId)) !== 'ON')
            return;
        const ours = await this.linkOf(scope, link);
        if (!ours)
            return;
        const name = (0, qbo_mapping_util_1.qboText)(ours.name);
        let entity = ours.qboId && isEntityType(ours.qboType)
            ? { id: ours.qboId, type: ours.qboType }
            : null;
        let current = entity
            ? await this.entityById(companyId, entity.type, entity.id)
            : null;
        if (!current) {
            entity = await this.findEntity(companyId, name);
            if (!entity)
                return;
            current = await this.entityById(companyId, entity.type, entity.id);
            if (!current)
                return;
            await this.saveLink(scope, link, entity, name);
        }
        else if ('subNameId' in link &&
            current.DisplayName !== name &&
            (ours.linkedAs === null || ours.linkedAs !== name)) {
            if (await this.renameEntity(companyId, entity, current.DisplayName, name))
                await this.saveLink(scope, link, entity, name);
        }
        await this.sendProfile(companyId, entity, ours, current);
    }
    async findOne(companyId, entity, where) {
        const res = await this.client.query(companyId, `select * from ${entity} where ${where} MAXRESULTS 1`);
        const list = res[entity];
        return list?.[0]?.Id ?? null;
    }
    async created(companyId, entity, body) {
        const res = await this.client.create(companyId, entity, body);
        const id = res[entity]?.Id;
        if (!id)
            throw new Error(`QuickBooks did not return the new ${entity}'s id`);
        this.logger.log(`company #${companyId}: created QuickBooks ${entity} ${id} (${JSON.stringify(body)})`);
        return id;
    }
    async removeQuietly(companyId, type, id) {
        try {
            await this.client.remove(companyId, type === 'Deposit' ? 'Deposit' : 'Purchase', id);
        }
        catch (err) {
            this.stopOn(err);
            if (!this.isNotFound(err))
                throw err;
        }
    }
    async fail(rowId, err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`row #${rowId}: QuickBooks push failed: ${message}`);
        await this.prisma.bankTransaction
            .update({
            where: { id: rowId },
            data: { qboError: message.slice(0, 2000) },
        })
            .catch(() => undefined);
    }
    stopOn(err) {
        if (err instanceof qbo_system_client_1.QboCallError &&
            (err.status === 409 || err.status === 401 || err.status === 0)) {
            this.logger.warn(`QuickBooks push stopped: ${err.message}`);
            throw new StopRun(err.message);
        }
        if (err instanceof qbo_system_client_1.QboCallError &&
            err.status === 404 &&
            /not connected/i.test(err.message)) {
            throw new StopRun(err.message);
        }
    }
    isNotFound(err) {
        return (err instanceof qbo_system_client_1.QboCallError &&
            /object not found|610|has been deleted|not found/i.test(err.message));
    }
};
exports.QuickBooksSyncService = QuickBooksSyncService;
__decorate([
    (0, schedule_1.Cron)('30 */2 * * * *'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", Promise)
], QuickBooksSyncService.prototype, "sweep", null);
exports.QuickBooksSyncService = QuickBooksSyncService = QuickBooksSyncService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        qbo_system_client_1.QboSystemClient,
        tax_service_1.TaxService])
], QuickBooksSyncService);
//# sourceMappingURL=quickbooks-sync.service.js.map