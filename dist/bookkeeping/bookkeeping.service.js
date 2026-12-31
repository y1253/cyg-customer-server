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
var BookkeepingService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.BookkeepingService = void 0;
exports.balanceFit = balanceFit;
exports.withBalanceCheck = withBalanceCheck;
exports.failedChecks = failedChecks;
exports.appendNote = appendNote;
exports.rereadable = rereadable;
const crypto_1 = require("crypto");
const fs_1 = require("fs");
const promises_1 = require("fs/promises");
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const stream_1 = require("stream");
const openai_client_1 = require("../ai/openai.client");
const subscription_service_1 = require("../billing/subscription.service");
const prisma_service_1 = require("../prisma/prisma.service");
const object_storage_service_1 = require("../storage/object-storage.service");
const opening_balance_query_1 = require("./opening-balance.query");
const opening_balance_util_1 = require("./opening-balance.util");
const reconcile_util_1 = require("./reconcile.util");
const statement_label_1 = require("./statement-label");
const statement_pdf_1 = require("./statement-pdf");
const statement_processor_service_1 = require("./statement-processor.service");
const statement_images_service_1 = require("./statement-images.service");
const statement_problem_util_1 = require("./statement-problem.util");
const statement_errors_service_1 = require("./statement-errors.service");
const change_feed_1 = require("../assistant/change-feed");
const tax_service_1 = require("./tax.service");
const scope_1 = require("./scope");
const splits_util_1 = require("./splits.util");
const fx_service_1 = require("./fx.service");
const name_memory_util_1 = require("./name-memory.util");
const statement_source_1 = require("./statement-source");
const duplicate_rows_util_1 = require("./duplicate-rows.util");
const day = (d) => d ? d.toISOString().slice(0, 10) : null;
function withFx(views, ctx, statements) {
    const entries = [];
    const out = views.map((v) => {
        if (!ctx.isForeign(v.statementId))
            return v;
        const { home, rate } = ctx.convert(v.statementId, v.postingDate ?? v.pendingDate, v.amount);
        entries.push({
            statementId: v.statementId,
            bankAccount: v.amount < 0 ? v.creditAccount : v.debitAccount,
            amount: v.amount,
            home,
        });
        return {
            ...v,
            currency: ctx.currencyOf(v.statementId),
            fxRate: rate,
            homeAmount: home,
        };
    });
    const revalued = new Map(ctx.revaluations(entries).map((r) => [r.statementId, r]));
    return out.flatMap((v, i) => {
        const r = revalued.get(v.statementId);
        if (!r || out.findIndex((x) => x.statementId === v.statementId) !== i) {
            return [v];
        }
        const s = statements.get(r.statementId);
        return [
            {
                key: `f:${r.statementId}`,
                id: 0,
                statementId: r.statementId,
                pendingDate: null,
                postingDate: r.date,
                description: `Exchange rate on ${r.date}: ${r.rate.toFixed(4)}`,
                name: r.offsetAccount,
                amount: 0,
                offsetAccount: r.offsetAccount,
                debitAccount: r.debitAccount,
                creditAccount: r.creditAccount,
                statementLabel: s ? (0, statement_label_1.statementLabel)(s) : '',
                kind: 'fx',
                currency: ctx.currencyOf(r.statementId),
                fxRate: r.rate,
                homeAmount: r.homeAmount,
            },
            v,
        ];
    });
}
function toView(s, currencies = new Map(), extra = {}) {
    const opening = s.openingBalance === null ? null : Number(s.openingBalance);
    const closing = s.closingBalance === null ? null : Number(s.closingBalance);
    return {
        id: s.id,
        filename: s.filename,
        sizeBytes: s.sizeBytes,
        status: s.status,
        error: s.error,
        errorDetail: s.status === 'FAILED' ? s.errorDetail : null,
        checks: s.status === 'NEEDS_REVIEW' ? failedChecks(s.verificationDetail) : [],
        customerNote: s.customerNote,
        accountName: s.accountName,
        accountKind: s.accountKind,
        currency: s.currency,
        accountCurrency: (0, opening_balance_query_1.effectiveCurrency)(s, currencies),
        bankName: s.bankName,
        label: (0, statement_label_1.statementLabel)(s),
        periodStart: day(s.periodStart),
        periodEnd: day(s.periodEnd),
        transactionCount: s.transactionCount,
        openingBalance: opening,
        closingBalance: closing,
        ...(extra.net !== undefined && {
            endingBalance: closing ??
                balanceFit(opening, null, extra.net, s.accountKind === 'CREDIT_CARD')
                    .expectedClosing,
        }),
        verification: s.verification,
        createdAt: s.createdAt,
        processedAt: s.processedAt,
        movedByCustomer: s.accountNameByCustomer !== null,
        source: s.source,
        problem: extra.saved
            ? (savedProblem(extra.saved) ?? null)
            : (0, statement_problem_util_1.statementProblem)({
                ...s,
                openingBalance: opening,
                closingBalance: closing,
                net: extra.net,
                reason: extra.reason,
                rechecked: extra.rechecked,
                rechecking: extra.rechecking,
            }),
        ...(extra.saved && { errors: extra.saved }),
        duplicateOf: s.duplicateOfStatementId
            ? { id: s.duplicateOfStatementId }
            : null,
        skippedDuplicates: skippedDuplicatesOf(s.duplicateRows),
    };
}
function skippedDuplicatesOf(json) {
    return (0, duplicate_rows_util_1.storedDuplicates)(json)
        .filter((d) => !d.kept)
        .map((d) => {
        const date = d.row.postingDate ?? d.row.pendingDate;
        return {
            index: d.index,
            date: typeof date === 'string' ? date.slice(0, 10) : null,
            amount: Number(d.row.amount),
            description: typeof d.row.description === 'string' ? d.row.description : '',
            matchedStatementId: d.matchedStatementId,
            matchedTransactionId: d.matchedTransactionId,
        };
    });
}
function moneyText(v) {
    if (typeof v !== 'string' && typeof v !== 'number')
        return null;
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(2) : null;
}
function sha256File(path) {
    return new Promise((resolve, reject) => {
        const hash = (0, crypto_1.createHash)('sha256');
        (0, fs_1.createReadStream)(path)
            .on('error', reject)
            .on('data', (chunk) => hash.update(chunk))
            .on('end', () => resolve(hash.digest('hex')));
    });
}
function savedProblem(saved) {
    const e = saved[0];
    return e && { kind: e.kind, title: e.title, text: e.text };
}
function staleErrors(s) {
    if (s.status !== client_1.StatementStatus.DONE &&
        s.status !== client_1.StatementStatus.NEEDS_REVIEW)
        return false;
    return (s.errorsCheckedAt === null ||
        (s.processedAt !== null && s.processedAt > s.errorsCheckedAt));
}
function balanceFit(opening, closing, net, card) {
    if (opening === null)
        return { balancesMatch: null, expectedClosing: null };
    const c = (n) => Math.round(n * 100);
    const expected = (c(opening) + (card ? -c(net) : c(net))) / 100;
    return {
        balancesMatch: closing === null ? null : c(expected) === c(closing),
        expectedClosing: expected,
    };
}
function withBalanceCheck(detail, fit, closing) {
    const others = (Array.isArray(detail) ? detail : []).filter((c) => {
        const check = c;
        return !(check?.name === 'balance' && check.page == null);
    });
    if (fit.balancesMatch === null || closing === null)
        return others;
    const check = {
        name: 'balance',
        expected: (0, reconcile_util_1.cents)(closing),
        actual: (0, reconcile_util_1.cents)(fit.expectedClosing ?? 0),
        ok: fit.balancesMatch,
        skipped: null,
    };
    return [...others, { ...check, text: (0, reconcile_util_1.describeCheck)(check) }];
}
function failedChecks(detail) {
    if (!Array.isArray(detail))
        return [];
    return detail.flatMap((c) => {
        const check = c;
        return check && !check.ok && !check.skipped && check.text
            ? [check.text]
            : [];
    });
}
function appendNote(had, note) {
    const add = note.trim();
    if (!had?.trim())
        return add.slice(0, 4000);
    if (had.includes(add))
        return had;
    return `${had.trim()}\n\n${add}`.slice(-4000);
}
let BookkeepingService = BookkeepingService_1 = class BookkeepingService {
    prisma;
    storage;
    openai;
    processor;
    tax;
    images;
    fx;
    errors;
    subscriptions;
    logger = new common_1.Logger(BookkeepingService_1.name);
    constructor(prisma, storage, openai, processor, tax, images, fx, errors, subscriptions) {
        this.prisma = prisma;
        this.storage = storage;
        this.openai = openai;
        this.processor = processor;
        this.tax = tax;
        this.images = images;
        this.fx = fx;
        this.errors = errors;
        this.subscriptions = subscriptions;
    }
    async upload(scope, files) {
        try {
            if (!files?.length)
                throw new common_1.BadRequestException('Choose at least one PDF statement');
            if (!this.storage.configured || !this.openai.configured) {
                throw new common_1.ServiceUnavailableException('Statement uploads are not available right now. Please try again later.');
            }
            const created = [];
            for (const file of files) {
                const sha256 = await sha256File(file.path);
                const same = await this.prisma.bankStatement.findFirst({
                    where: { ...(0, scope_1.scopeWhere)(scope), deletedAt: null, sha256 },
                    orderBy: { id: 'asc' },
                });
                if (same) {
                    this.logger.log(`book ${scope.bookId}: "${file.originalname}" is already statement #${same.id} — not uploaded again`);
                    created.push({
                        ...toView(same),
                        alreadyUploaded: true,
                        uploadedAs: file.originalname.slice(0, 191),
                    });
                    continue;
                }
                const key = `${(0, scope_1.storagePrefix)(scope)}/${(0, crypto_1.randomUUID)()}.pdf`;
                await this.storage.putFile(key, file.path, 'application/pdf');
                const row = await this.prisma.bankStatement.create({
                    data: {
                        ...(0, scope_1.scopeWhere)(scope),
                        filename: file.originalname.slice(0, 191),
                        storageKey: key,
                        sizeBytes: file.size,
                        sha256,
                    },
                });
                created.push(toView(row));
            }
            return created;
        }
        finally {
            await Promise.all((files ?? []).map((f) => (0, promises_1.unlink)(f.path).catch(() => undefined)));
        }
    }
    async generateChecked(scope) {
        if (this.subscriptions && (await this.waitingCount(scope)))
            await this.subscriptions.assertCanAddTransactions(scope.customerId);
        return this.generate(scope);
    }
    waitingCount(scope) {
        return this.prisma.bankStatement.count({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                deletedAt: null,
                status: client_1.StatementStatus.UPLOADED,
            },
        });
    }
    async generate(scope) {
        const { count } = await this.prisma.bankStatement.updateMany({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                deletedAt: null,
                status: client_1.StatementStatus.UPLOADED,
            },
            data: { status: client_1.StatementStatus.PENDING },
        });
        if (count)
            this.processor.processSoon();
        return { queued: count, taxing: false };
    }
    async list(scope) {
        const [rows, currencies, opening, saved] = await Promise.all([
            this.prisma.bankStatement.findMany({
                where: { ...(0, scope_1.scopeWhere)(scope), deletedAt: null },
                orderBy: { createdAt: 'desc' },
            }),
            (0, opening_balance_query_1.accountCurrencies)(this.prisma, scope),
            (0, opening_balance_query_1.loadOpeningStatements)(this.prisma, scope),
            this.errors?.openFor(scope),
        ]);
        if (rows.some(staleErrors))
            this.errors?.refreshSoon(scope);
        const starts = new Map([...(0, opening_balance_util_1.startsByAccount)((0, opening_balance_util_1.openingChain)(opening)).values()].flat().map((s) => [
            s.statementId,
            {
                date: s.date,
                amount: s.amount,
                ...(s.derived && { derived: s.derived }),
                reason: s.reason,
            },
        ]));
        const byId = new Map(rows.map((r) => [r.id, r]));
        const nets = new Map([...opening, ...(opening.bridges ?? [])].map((o) => [o.id, o.net]));
        const busy = (r) => r?.status === client_1.StatementStatus.PENDING ||
            r?.status === client_1.StatementStatus.PROCESSING;
        return rows.map((r) => {
            const start = starts.get(r.id);
            const reason = start?.reason;
            const previous = reason?.kind === 'MISMATCH'
                ? byId.get(reason.previousStatementId)
                : undefined;
            return {
                ...toView(r, currencies, {
                    reason,
                    net: nets.get(r.id),
                    ...(saved && !staleErrors(r) && { saved: saved.get(r.id) ?? [] }),
                    rechecked: r.chainRereadAt !== null && previous?.chainRereadAt != null,
                    rechecking: busy(previous) ||
                        (r.chainRereadAt !== null &&
                            (r.processedAt === null || r.processedAt < r.chainRereadAt)),
                }),
                startingBalance: start ?? null,
            };
        });
    }
    async transactions(scope, statementIds) {
        const [rows, statements, rules, attached, subNames, descRules, kinds] = await Promise.all([
            this.prisma.bankTransaction.findMany({
                where: {
                    ...(0, scope_1.scopeWhere)(scope),
                    ...(statementIds?.length && { statementId: { in: statementIds } }),
                    statement: { deletedAt: null, status: client_1.StatementStatus.DONE },
                },
                include: {
                    statement: {
                        select: {
                            accountName: true,
                            bankName: true,
                            filename: true,
                            periodStart: true,
                            periodEnd: true,
                        },
                    },
                },
            }),
            (0, opening_balance_query_1.loadOpeningStatements)(this.prisma, scope),
            this.prisma.taxAgency.findMany({
                where: (0, scope_1.scopeWhere)(scope),
                select: { id: true, name: true },
            }),
            this.prisma.transactionAttachment.findMany({
                where: {
                    ...(0, scope_1.scopeWhere)(scope),
                    deletedAt: null,
                    transactionId: { not: null },
                },
                select: { id: true, kind: true, filename: true, transactionId: true },
                orderBy: { id: 'asc' },
            }),
            this.prisma.subName.findMany({
                where: { bookId: scope.bookId },
                select: { id: true, name: true, nameId: true, category: true },
            }),
            this.prisma.customerNameRule.findMany({
                where: { ...(0, scope_1.scopeWhere)(scope), matchType: 'DESCRIPTION' },
                select: { matchKey: true, name: true, subNameId: true },
            }),
            this.prisma.accrualKind.findMany({
                where: { bookId: scope.bookId, deletedAt: null },
                select: { id: true, name: true },
            }),
        ]);
        const kindName = new Map(kinds.map((k) => [k.id, k.name]));
        const subNameOf = new Map(subNames.map((s) => [s.id, { id: s.id, name: s.name }]));
        const ownerOf = new Map(descRules.map((r) => [r.matchKey, r]));
        const ruleOf = new Map(rules.map((r) => [r.id, r]));
        const attachmentsOf = new Map();
        for (const a of attached) {
            const list = attachmentsOf.get(a.transactionId) ?? [];
            list.push({ id: a.id, kind: a.kind, filename: a.filename });
            attachmentsOf.set(a.transactionId, list);
        }
        const byId = new Map(statements.map((s) => [s.id, s]));
        const totals = (0, splits_util_1.splitTotals)(rows.map((r) => ({ splitOfId: r.splitOfId, amount: Number(r.amount) })));
        const viewOf = (r) => ({
            key: r.splitOfId ? `s:${r.id}` : `t:${r.id}`,
            id: r.id,
            statementId: r.statementId,
            pendingDate: day(r.pendingDate),
            postingDate: day(r.postingDate),
            description: r.description,
            ...(r.memo && { memo: r.memo }),
            name: r.name,
            ...(r.itemName && { itemName: r.itemName }),
            ...(r.subNameId !== null &&
                subNameOf.has(r.subNameId) && { subName: subNameOf.get(r.subNameId) }),
            ...((main) => main && { exception: { main } })((0, name_memory_util_1.exceptionFrom)(r, ownerOf.get((0, name_memory_util_1.descriptionKey)(r.description)), (id) => subNameOf.get(id)?.name)),
            amount: (0, splits_util_1.remainderOf)({ ...r, amount: Number(r.amount) }, totals),
            offsetAccount: r.offsetAccount,
            debitAccount: r.debitAccount,
            creditAccount: r.creditAccount,
            statementLabel: (0, statement_label_1.statementLabel)(r.statement),
            ...(r.splitOfId && { splitOfId: r.splitOfId, kind: 'split' }),
            ...(r.splitRuleId !== null &&
                ruleOf.has(r.splitRuleId) && { splitRule: ruleOf.get(r.splitRuleId) }),
            ...(attachmentsOf.has(r.id) && { attachments: attachmentsOf.get(r.id) }),
            ...(r.accrualType && {
                accrual: {
                    type: r.accrualType,
                    ...(r.accrualKindId !== null &&
                        kindName.has(r.accrualKindId) && {
                        kindId: r.accrualKindId,
                        label: kindName.get(r.accrualKindId),
                    }),
                    ...(r.docNumber && { docNumber: r.docNumber }),
                    ...(r.dueDate && { dueDate: day(r.dueDate) }),
                },
            }),
        });
        const familyOf = new Map();
        for (const r of rows) {
            if (!r.splitOfId)
                continue;
            familyOf.set(r.splitOfId, [...(familyOf.get(r.splitOfId) ?? []), r]);
        }
        const splitsOf = new Map();
        for (const [parentId, family] of familyOf) {
            splitsOf.set(parentId, (0, splits_util_1.splitTree)(family).map(({ row, depth }) => ({
                ...viewOf(row),
                ...(row.parentSplitId !== null && {
                    parentSplitId: row.parentSplitId,
                }),
                depth,
            })));
        }
        const wanted = statementIds?.length ? new Set(statementIds) : null;
        const openings = (0, opening_balance_util_1.openingRows)(statements).filter((o) => !wanted || wanted.has(o.statementId));
        const keyed = [
            ...rows
                .filter((r) => !r.splitOfId)
                .map((r) => ({
                postingDate: r.postingDate,
                statementId: r.statementId,
                position: r.position,
                view: viewOf(r),
            })),
            ...openings.map((o) => ({
                postingDate: o.postingDate,
                statementId: o.statementId,
                position: opening_balance_util_1.OPENING_POSITION,
                view: {
                    key: `o:${o.statementId}`,
                    id: 0,
                    statementId: o.statementId,
                    pendingDate: null,
                    postingDate: day(o.postingDate),
                    description: o.description,
                    name: null,
                    amount: o.amount,
                    offsetAccount: o.offsetAccount,
                    debitAccount: o.debitAccount,
                    creditAccount: o.creditAccount,
                    statementLabel: (0, statement_label_1.statementLabel)(byId.get(o.statementId)),
                    kind: 'opening',
                },
            })),
        ];
        const sorted = keyed.sort((a, b) => -(0, opening_balance_util_1.ledgerOrder)(a, b)).map((k) => k.view);
        const views = sorted.flatMap((p) => p.kind ? [p] : [p, ...(splitsOf.get(p.id) ?? [])]);
        const ctx = await this.fx.context(scope, statements);
        return ctx.anyForeign ? withFx(views, ctx, byId) : views;
    }
    async file(scope, id) {
        const f = await this.fileInfo(scope, id);
        if (f.generated) {
            const buf = await this.feedStatementPdf(scope, await this.owned(scope, id));
            return {
                stream: stream_1.Readable.from(buf),
                filename: f.filename,
                size: buf.length,
            };
        }
        return {
            stream: await this.storage.getStream(f.storageKey),
            filename: f.filename,
            size: f.size,
        };
    }
    async fileInfo(scope, id) {
        const s = await this.owned(scope, id);
        if (!s.storageKey && (0, statement_source_1.isFeedSource)(s.source)) {
            return {
                storageKey: '',
                filename: `${(0, statement_label_1.statementLabel)(s).replace(/[\\/:*?"<>|]/g, '-')}.pdf`,
                size: 0,
                generated: true,
            };
        }
        if (!s.storageKey)
            throw new common_1.NotFoundException('There is no PDF of this statement');
        const info = await this.storage.head(s.storageKey);
        if (!info)
            throw new common_1.NotFoundException('The original PDF of this statement is no longer stored');
        return {
            storageKey: s.storageKey,
            filename: s.filename,
            size: info.size,
            generated: false,
        };
    }
    async feedStatementPdf(scope, s) {
        const [rows, book, currencies] = await Promise.all([
            this.prisma.bankTransaction.findMany({
                where: { ...(0, scope_1.scopeWhere)(scope), statementId: s.id, splitOfId: null },
                orderBy: [{ position: 'asc' }, { id: 'asc' }],
                select: {
                    postingDate: true,
                    pendingDate: true,
                    name: true,
                    description: true,
                    amount: true,
                },
            }),
            this.prisma.book.findUnique({
                where: { id: scope.bookId },
                select: { name: true },
            }),
            (0, opening_balance_query_1.accountCurrencies)(this.prisma, scope),
        ]);
        const num = (v) => v === null || v === undefined ? null : Number(v);
        return (0, statement_pdf_1.statementPdf)({
            title: (0, statement_label_1.statementLabel)(s),
            bankName: s.bankName,
            accountName: s.accountName,
            owner: book?.name ?? '',
            periodStart: s.periodStart,
            periodEnd: s.periodEnd,
            currency: (0, opening_balance_query_1.effectiveCurrency)(s, currencies),
            creditCard: s.accountKind === 'CREDIT_CARD',
            opening: num(s.openingBalance),
            closing: num(s.closingBalance),
            rows: rows.map((r) => ({
                postingDate: r.postingDate,
                pendingDate: r.pendingDate,
                name: r.name,
                description: r.description,
                amount: Number(r.amount),
            })),
        });
    }
    async setMemo(scope, id, raw) {
        const row = await this.prisma.bankTransaction.findFirst({
            where: { id, ...(0, scope_1.scopeWhere)(scope), splitOfId: null },
            select: { id: true, description: true },
        });
        if (!row)
            throw new common_1.NotFoundException('Transaction not found');
        const text = raw.replace(/\s+/g, ' ').trim().slice(0, 512);
        const memo = text && text !== row.description.trim() ? text : null;
        await this.prisma.bankTransaction.update({
            where: { id },
            data: { memo },
        });
        return memo;
    }
    async retry(scope, id, note, opts = {}) {
        const s = await this.owned(scope, id);
        if ((0, statement_source_1.isFeedSource)(s.source)) {
            throw new common_1.BadRequestException('A bank-feed month comes straight from the bank — it cannot be read again');
        }
        if (s.status !== client_1.StatementStatus.FAILED &&
            s.status !== client_1.StatementStatus.NEEDS_REVIEW &&
            s.status !== client_1.StatementStatus.DONE) {
            throw new common_1.BadRequestException('This statement is still waiting or being read');
        }
        await this.subscriptions?.assertUnderCost(scope.customerId);
        const row = await this.prisma.bankStatement.update({
            where: { id: s.id },
            data: {
                status: client_1.StatementStatus.PENDING,
                attempts: 0,
                runs: 0,
                error: null,
                errorDetail: null,
                ...(note === undefined
                    ? {}
                    : {
                        customerNote: (opts.append && note.trim()
                            ? appendNote(s.customerNote, note)
                            : note.trim().slice(0, 4000)) || null,
                    }),
            },
        });
        this.processor.processSoon();
        this.errors?.refreshSoon(scope);
        return toView(row);
    }
    async keepDuplicate(scope, id, index) {
        const s = await this.owned(scope, id);
        if (s.status !== client_1.StatementStatus.DONE &&
            s.status !== client_1.StatementStatus.NEEDS_REVIEW) {
            throw new common_1.BadRequestException('This statement is being read right now');
        }
        const list = (0, duplicate_rows_util_1.storedDuplicates)(s.duplicateRows);
        const entry = list.find((d) => d.index === index && !d.kept);
        if (!entry)
            throw new common_1.NotFoundException('That transaction is not skipped');
        const r = entry.row;
        const date = (v) => typeof v === 'string' && v ? new Date(v) : null;
        const str = (v) => (typeof v === 'string' ? v : null);
        const int = (v) => (typeof v === 'number' ? v : null);
        entry.kept = true;
        const left = list
            .filter((d) => !d.kept)
            .reduce((sum, d) => sum + Math.round(Number(d.row.amount) * 100), 0);
        const anyLeft = list.some((d) => !d.kept);
        const [made, row] = await this.prisma.$transaction([
            this.prisma.bankTransaction.create({
                data: {
                    ...(0, scope_1.scopeWhere)(scope),
                    statementId: s.id,
                    position: int(r.position) ?? index,
                    pendingDate: date(r.pendingDate),
                    postingDate: date(r.postingDate),
                    description: str(r.description) ?? '(no description)',
                    name: str(r.name),
                    amount: moneyText(r.amount) ?? '0.00',
                    balanceAfter: moneyText(r.balanceAfter),
                    offsetAccount: str(r.offsetAccount) ?? 'Uncategorized',
                    debitAccount: str(r.debitAccount) ?? '',
                    creditAccount: str(r.creditAccount) ?? '',
                    generalRuleId: int(r.generalRuleId),
                    personalRuleId: int(r.personalRuleId),
                    exceptionRuleId: int(r.exceptionRuleId),
                    ruleName: str(r.ruleName),
                    subNameId: int(r.subNameId),
                    manualEdit: r.manualEdit === true,
                },
                select: { id: true },
            }),
            this.prisma.bankStatement.update({
                where: { id: s.id },
                data: {
                    duplicateRows: list,
                    duplicateNet: anyLeft ? (left / 100).toFixed(2) : null,
                    duplicateOfStatementId: null,
                    transactionCount: { increment: 1 },
                },
            }),
        ]);
        if (s.status === client_1.StatementStatus.DONE)
            await this.processor.applySplitRules(scope, [made.id]);
        this.logger.log(`statement #${s.id}: skipped row ${index} kept by the customer (transaction #${made.id})`);
        change_feed_1.changeFeed.bump(scope.customerId);
        this.errors?.refreshSoon(scope);
        if (s.accountName)
            void this.processor.recheckChains(scope, [s.accountName]);
        return toView(row);
    }
    async retryProblems(scope) {
        await this.subscriptions?.assertUnderCost(scope.customerId);
        const all = await this.list(scope);
        let queued = 0;
        for (const s of all.filter(rereadable)) {
            try {
                await this.retry(scope, s.id);
                queued++;
            }
            catch {
            }
        }
        if (queued)
            change_feed_1.changeFeed.bump(scope.customerId);
        return { queued };
    }
    async sameAccountToRetry(scope, id) {
        const s = await this.owned(scope, id);
        const account = s.accountNameByCustomer ?? s.accountName;
        if (!account)
            return [s.id];
        const others = await this.prisma.bankStatement.findMany({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                deletedAt: null,
                id: { not: s.id },
                source: { notIn: statement_source_1.FEED_SOURCES },
                AND: [
                    {
                        OR: [
                            {
                                status: {
                                    in: [client_1.StatementStatus.FAILED, client_1.StatementStatus.NEEDS_REVIEW],
                                },
                            },
                            { status: client_1.StatementStatus.DONE, verification: 'UNVERIFIED' },
                        ],
                    },
                    {
                        OR: [
                            { accountNameByCustomer: account },
                            { accountNameByCustomer: null, accountName: account },
                        ],
                    },
                ],
            },
            select: { id: true },
            orderBy: { periodStart: 'asc' },
        });
        return [s.id, ...others.map((o) => o.id)];
    }
    async setBalances(scope, id, input) {
        const s = await this.owned(scope, id);
        if ((0, statement_source_1.isFeedSource)(s.source)) {
            throw new common_1.BadRequestException("A bank-feed month's balances come from the bank itself and cannot be changed. If they look wrong, check the account's start date or reconnect the bank.");
        }
        if (s.status !== client_1.StatementStatus.DONE) {
            throw new common_1.BadRequestException('Only a statement that was read can have its balances set — read it again with retry_statement and a note instead');
        }
        const money = (n) => n === undefined ? undefined : n === null ? null : n.toFixed(2);
        const opening = money(input.openingBalance);
        const closing = money(input.closingBalance);
        if (opening === undefined && closing === undefined) {
            throw new common_1.BadRequestException('Give the opening or the closing balance');
        }
        const words = [
            opening !== undefined
                ? `opening balance is ${opening ?? 'not printed'}`
                : '',
            closing !== undefined
                ? `closing balance is ${closing ?? 'not printed'}`
                : '',
        ]
            .filter(Boolean)
            .join(' and ');
        const line = `The ${words} (customer: ${input.reason.trim().slice(0, 500)})`;
        const customerNote = [s.customerNote?.trim(), line]
            .filter(Boolean)
            .join('\n')
            .slice(-4000);
        const row = await this.prisma.bankStatement.update({
            where: { id: s.id },
            data: {
                ...(opening === undefined ? {} : { openingBalance: opening }),
                ...(closing === undefined ? {} : { closingBalance: closing }),
                customerNote,
            },
        });
        const sum = await this.prisma.bankTransaction.aggregate({
            where: { statementId: s.id, splitOfId: null },
            _sum: { amount: true },
        });
        const fit = balanceFit(row.openingBalance === null ? null : Number(row.openingBalance), row.closingBalance === null ? null : Number(row.closingBalance), Number(sum._sum.amount ?? 0), row.accountKind === 'CREDIT_CARD');
        const checked = await this.prisma.bankStatement.update({
            where: { id: s.id },
            data: {
                verificationDetail: withBalanceCheck(row.verificationDetail, fit, row.closingBalance === null ? null : Number(row.closingBalance)),
            },
        });
        await this.errors?.refreshBook(scope);
        const saved = await this.errors?.openFor(scope, [s.id]);
        const fitAdvice = fit.balancesMatch === true
            ? null
            : fit.balancesMatch === false
                ? `Opening ± this statement's transactions comes to ${fit.expectedClosing?.toFixed(2)}, not the closing balance — the transactions themselves were read wrong. Tell the customer, and read it again with retry_statement (a note quoting the printed balances) instead of setting more balances.`
                : 'Its opening or closing balance is still unknown, so its transactions are NOT checked. Read it again with retry_statement (a note quoting the printed balances) so they are.';
        const carry = saved?.get(s.id)?.some((e) => e.kind === 'MISMATCH')
            ? await this.carryOverAdvice(scope, s.id)
            : null;
        const advice = [fitAdvice, carry].filter(Boolean).join(' ');
        return {
            statement: toView(checked, undefined, {
                net: Number(sum._sum.amount ?? 0),
                ...(saved && { saved: saved.get(s.id) ?? [] }),
            }),
            ...fit,
            ...(advice ? { advice } : {}),
        };
    }
    async carryOverAdvice(scope, statementId) {
        const start = (0, opening_balance_util_1.openingChain)(await (0, opening_balance_query_1.loadOpeningStatements)(this.prisma, scope)).find((r) => r.statementId === statementId);
        const previous = start?.reason && 'previousStatementId' in start.reason
            ? start.reason.previousStatementId
            : null;
        return (`It still does not carry over from the statement before it${previous ? ` (statementId ${previous})` : ''} — ` +
            "setting THIS statement's balances never fixes that, so do not say it is fixed. " +
            `When that statement's running balance ends where this one opens, its transactions were read wrong: read ${previous ? `statement ${previous}` : 'it'} again with retry_statement (note = the customer's figures).`);
    }
    async remove(scope, id) {
        const s = await this.owned(scope, id);
        await this.prisma.bankStatement.update({
            where: { id: s.id },
            data: { deletedAt: new Date() },
        });
        await this.images.removeFor(scope, s.id);
        await this.processor.recheckChains(scope, [s.accountName]);
        this.errors?.refreshSoon(scope);
    }
    async moveStatement(scope, id, rawName) {
        const s = await this.owned(scope, id);
        if (s.status !== client_1.StatementStatus.DONE &&
            s.status !== client_1.StatementStatus.NEEDS_REVIEW) {
            throw new common_1.BadRequestException('Only a statement that has been read can be moved');
        }
        const name = rawName.trim().replace(/\s+/g, ' ');
        if (!name || name.length > 191) {
            throw new common_1.BadRequestException('Enter an account name');
        }
        const old = s.accountName;
        if (name === old)
            return toView(s);
        const target = await this.prisma.bankStatement.findFirst({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                accountName: name,
                deletedAt: null,
                id: { not: s.id },
            },
            select: { accountKind: true },
        });
        const row = await this.prisma.$transaction(async (tx) => {
            await tx.bankTransaction.updateMany({
                where: { statementId: s.id, amount: { lt: 0 } },
                data: { creditAccount: name },
            });
            await tx.bankTransaction.updateMany({
                where: { statementId: s.id, amount: { gte: 0 } },
                data: { debitAccount: name },
            });
            const updated = await tx.bankStatement.update({
                where: { id: s.id },
                data: {
                    accountName: name,
                    accountNameByCustomer: name,
                    accountKind: target ? target.accountKind : s.accountKind,
                },
            });
            if (old) {
                const left = await tx.bankStatement.count({
                    where: { ...(0, scope_1.scopeWhere)(scope), accountName: old, deletedAt: null },
                });
                if (left === 0) {
                    const kept = await tx.customerAccountType.findFirst({
                        where: { ...(0, scope_1.scopeWhere)(scope), account: name },
                    });
                    if (kept) {
                        await tx.customerAccountType.deleteMany({
                            where: { ...(0, scope_1.scopeWhere)(scope), account: old },
                        });
                    }
                    else {
                        await tx.customerAccountType.updateMany({
                            where: { ...(0, scope_1.scopeWhere)(scope), account: old },
                            data: { account: name },
                        });
                    }
                    const keptCurrency = await tx.customerAccountCurrency.findFirst({
                        where: { ...(0, scope_1.scopeWhere)(scope), account: name },
                    });
                    if (keptCurrency) {
                        await tx.customerAccountCurrency.deleteMany({
                            where: { ...(0, scope_1.scopeWhere)(scope), account: old },
                        });
                    }
                    else {
                        await tx.customerAccountCurrency.updateMany({
                            where: { ...(0, scope_1.scopeWhere)(scope), account: old },
                            data: { account: name },
                        });
                    }
                }
            }
            return updated;
        });
        this.logger.log(`${(0, scope_1.bookLabel)(scope)}: statement #${s.id} moved "${old}" -> "${name}"`);
        change_feed_1.changeFeed.bump(scope.customerId);
        await this.processor.recheckChains(scope, [old, name]);
        this.errors?.refreshSoon(scope);
        return toView(row);
    }
    async owned(scope, id) {
        const s = await this.prisma.bankStatement.findFirst({
            where: { id, ...(0, scope_1.scopeWhere)(scope), deletedAt: null },
        });
        if (!s)
            throw new common_1.NotFoundException('Statement not found');
        return s;
    }
};
exports.BookkeepingService = BookkeepingService;
exports.BookkeepingService = BookkeepingService = BookkeepingService_1 = __decorate([
    (0, common_1.Injectable)(),
    __param(7, (0, common_1.Optional)()),
    __param(8, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        object_storage_service_1.ObjectStorageService,
        openai_client_1.OpenAiClient,
        statement_processor_service_1.StatementProcessorService,
        tax_service_1.TaxService,
        statement_images_service_1.StatementImagesService,
        fx_service_1.FxService,
        statement_errors_service_1.StatementErrorsService,
        subscription_service_1.SubscriptionService])
], BookkeepingService);
function rereadable(s) {
    if ((0, statement_source_1.isFeedSource)(s.source))
        return false;
    if (s.status === 'FAILED' || s.status === 'NEEDS_REVIEW')
        return true;
    return s.status === 'DONE' && !!s.problem && s.problem.kind !== 'MISSING';
}
//# sourceMappingURL=bookkeeping.service.js.map