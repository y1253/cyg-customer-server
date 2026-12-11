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
var FeatureRequestsService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.FeatureRequestsService = void 0;
const common_1 = require("@nestjs/common");
const schedule_1 = require("@nestjs/schedule");
const answer_html_1 = require("../mail/answer-html");
const customer_messenger_service_1 = require("../messaging/customer-messenger.service");
const prisma_service_1 = require("../prisma/prisma.service");
const schedules_service_1 = require("../schedules/schedules.service");
const feature_requests_store_1 = require("./feature-requests.store");
const request_filer_service_1 = require("./request-filer.service");
const request_queue_util_1 = require("./request-queue.util");
const BATCH = 20;
const iso = (d) => d?.toISOString() ?? null;
const LINK_INCLUDE = {
    featureRequest: {
        include: {
            _count: { select: { customers: true } },
            queue: { where: { deletedAt: null }, select: { position: true } },
        },
    },
};
function toView(l, book, queueTotal) {
    const r = l.featureRequest;
    return {
        id: r.id,
        summary: r.summary,
        request: l.request,
        status: r.status,
        type: r.type,
        staffNote: r.staffNote,
        channel: l.channel,
        book,
        createdAt: l.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
        viewedAt: iso(r.viewedAt),
        plannedAt: iso(r.plannedAt),
        declinedAt: iso(r.declinedAt),
        doneAt: iso(r.doneAt),
        people: r._count.customers,
        queuePosition: r.queue[0]?.position || null,
        queueTotal,
        writing: false,
    };
}
function writingView(s) {
    return {
        id: -s.id,
        summary: 'Screen recording',
        request: '',
        status: 'OPEN',
        type: 'BUG',
        staffNote: null,
        channel: 'RECORD',
        book: null,
        createdAt: s.startedAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
        viewedAt: null,
        plannedAt: null,
        declinedAt: null,
        doneAt: null,
        people: 1,
        queuePosition: null,
        queueTotal: 0,
        writing: true,
    };
}
let FeatureRequestsService = FeatureRequestsService_1 = class FeatureRequestsService {
    prisma;
    messenger;
    schedules;
    filer;
    logger = new common_1.Logger(FeatureRequestsService_1.name);
    ticking = false;
    constructor(prisma, messenger, schedules, filer) {
        this.prisma = prisma;
        this.messenger = messenger;
        this.schedules = schedules;
        this.filer = filer;
    }
    async listForCustomer(customerId) {
        const [links, queueTotal, recording] = await Promise.all([
            this.prisma.featureRequestCustomer.findMany({
                where: { customerId },
                orderBy: { id: 'desc' },
                take: 200,
                include: LINK_INCLUDE,
            }),
            this.prisma.requestQueue.count({
                where: {
                    deletedAt: null,
                    featureRequest: { status: { in: [...request_queue_util_1.QUEUED_STATUSES] } },
                },
            }),
            this.prisma.liveSession.findMany({
                where: { customerId, mode: 'RECORD', status: 'PROCESSING' },
                select: { id: true, startedAt: true, updatedAt: true },
            }),
        ]);
        const bookIds = [
            ...new Set(links.map((r) => r.bookId).filter((id) => id !== null)),
        ];
        const books = bookIds.length
            ? await this.prisma.book.findMany({
                where: { id: { in: bookIds }, customerId },
                select: { id: true, name: true },
            })
            : [];
        const bookName = new Map(books.map((b) => [b.id, b.name]));
        return [
            ...recording.map(writingView),
            ...links.map((l) => toView(l, l.bookId !== null ? (bookName.get(l.bookId) ?? null) : null, queueTotal)),
        ];
    }
    async createForCustomer(customerId, input) {
        if (!(await (0, feature_requests_store_1.mayAddRequest)(this.prisma, customerId)))
            throw new common_1.HttpException(`You can send up to ${feature_requests_store_1.TYPED_PER_DAY} requests a day. Please try again tomorrow.`, common_1.HttpStatus.TOO_MANY_REQUESTS);
        const summary = (0, feature_requests_store_1.cleanSummary)(input.summary);
        const filed = await this.filer.file({
            scope: { customerId, bookId: null, companyId: null },
            channel: 'FORM',
            conversationId: null,
            messageId: null,
            type: input.type ?? 'FEATURE',
            summary,
            request: input.request?.trim() || summary,
        });
        const view = (await this.listForCustomer(customerId)).find((v) => v.id === filed.id);
        if (!view)
            throw new Error(`request #${filed.id} was not saved`);
        return view;
    }
    async tick() {
        if (this.ticking)
            return;
        this.ticking = true;
        try {
            const due = await this.prisma.featureRequestCustomer.findMany({
                where: {
                    notifiedAt: null,
                    notifyError: null,
                    featureRequest: { status: 'DONE' },
                },
                orderBy: { id: 'asc' },
                take: BATCH,
                include: {
                    featureRequest: { select: { summary: true, staffNote: true } },
                },
            });
            for (const l of due) {
                const claimed = await this.prisma.featureRequestCustomer.updateMany({
                    where: {
                        id: l.id,
                        notifiedAt: null,
                        featureRequest: { status: 'DONE' },
                    },
                    data: { notifiedAt: new Date() },
                });
                if (!claimed.count)
                    continue;
                const error = await this.notify(l).catch((err) => err instanceof Error ? err.message : String(err));
                const tag = `feature request #${l.featureRequestId} (customer ${l.customerId})`;
                if (error) {
                    this.logger.warn(`${tag} not sent: ${error}`);
                    await this.prisma.featureRequestCustomer.update({
                        where: { id: l.id },
                        data: { notifyError: error.slice(0, 512) },
                    });
                }
                else {
                    this.logger.log(`${tag}: customer told it is done`);
                }
            }
        }
        catch (err) {
            this.logger.error(`feature request tick failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        finally {
            this.ticking = false;
        }
    }
    async notify(l) {
        const customer = await this.prisma.customer.findFirst({
            where: { id: l.customerId, deletedAt: null },
            select: { id: true },
        });
        if (!customer)
            return 'The customer account no longer exists.';
        const conversation = l.conversationId
            ? await this.prisma.aiConversation.findUnique({
                where: { id: l.conversationId },
                select: { channel: true, peer: true },
            })
            : null;
        const target = (0, feature_requests_store_1.doneTarget)({
            channel: conversation?.channel ?? 'BOT',
            peer: conversation?.peer ?? null,
        }, this.messenger.smsConfigured, await this.schedules.delivery(l.customerId, true));
        if (!target)
            return 'No email address or phone number to send to.';
        const text = (0, feature_requests_store_1.featureDoneText)(l.featureRequest.summary, l.featureRequest.staffNote);
        if (target.channel === 'SMS') {
            const outcome = await this.messenger.send({
                channel: 'SMS',
                to: target.to,
                body: text,
                meta: {
                    customerId: l.customerId,
                    bookId: l.bookId,
                    companyId: l.companyId,
                    purpose: 'FEATURE_DONE',
                },
            });
            if (outcome !== 'sent')
                return `The text was not sent (${outcome}).`;
            if (l.bookId !== null) {
                await this.schedules.logText({
                    customerId: l.customerId,
                    bookId: l.bookId,
                    companyId: l.companyId,
                }, target.to, text);
            }
            return null;
        }
        return this.schedules.email(target.to, {
            subject: 'What you asked for is now available',
            text,
            html: (0, answer_html_1.answerHtml)(text),
            attachments: [],
        });
    }
};
exports.FeatureRequestsService = FeatureRequestsService;
__decorate([
    (0, schedule_1.Cron)(schedule_1.CronExpression.EVERY_MINUTE),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", Promise)
], FeatureRequestsService.prototype, "tick", null);
exports.FeatureRequestsService = FeatureRequestsService = FeatureRequestsService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        customer_messenger_service_1.CustomerMessenger,
        schedules_service_1.SchedulesService,
        request_filer_service_1.RequestFilerService])
], FeatureRequestsService);
//# sourceMappingURL=feature-requests.service.js.map