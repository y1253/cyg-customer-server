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
var RequestFilerService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.RequestFilerService = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const openai_client_1 = require("../ai/openai.client");
const ai_usage_context_1 = require("../ai/ai-usage.context");
const change_feed_1 = require("../assistant/change-feed");
const prisma_service_1 = require("../prisma/prisma.service");
const feature_requests_store_1 = require("./feature-requests.store");
const request_match_util_1 = require("./request-match.util");
const request_queue_service_1 = require("./request-queue.service");
const request_queue_util_1 = require("./request-queue.util");
let RequestFilerService = RequestFilerService_1 = class RequestFilerService {
    prisma;
    openai;
    config;
    queue;
    logger = new common_1.Logger(RequestFilerService_1.name);
    constructor(prisma, openai, config, queue) {
        this.prisma = prisma;
        this.openai = openai;
        this.config = config;
        this.queue = queue;
    }
    async file(input, now = new Date()) {
        const request = (input.request.trim() || input.summary.trim()).slice(0, feature_requests_store_1.REQUEST_MAX);
        const summary = (0, feature_requests_store_1.cleanSummary)(input.summary) || (0, feature_requests_store_1.cleanSummary)(request);
        const customerId = input.scope.customerId;
        let existing = input.conversationId !== null && !input.video
            ? await this.prisma.featureRequestCustomer.findFirst({
                where: {
                    customerId,
                    conversationId: input.conversationId,
                    createdAt: { gte: new Date(now.getTime() - feature_requests_store_1.DEDUPE_MS) },
                    featureRequest: { status: 'OPEN' },
                },
                orderBy: { id: 'desc' },
                select: { featureRequestId: true },
            })
            : null;
        let id = existing?.featureRequestId ?? null;
        const recent = id !== null;
        if (id === null)
            id = await this.findSame(input.scope, input.type, { summary, request });
        let joined = false;
        if (id !== null) {
            joined = true;
            existing = await this.prisma.featureRequestCustomer.findUnique({
                where: {
                    featureRequestId_customerId: { featureRequestId: id, customerId },
                },
                select: { featureRequestId: true },
            });
            if (!existing)
                await this.prisma.featureRequestCustomer
                    .create({
                    data: {
                        ...this.link(id, input, request),
                        notifiedStatus: await this.statusOf(id),
                        notifiedCommentId: await this.newestCommentId(id),
                    },
                })
                    .catch((err) => {
                    if (err.code !== 'P2002')
                        throw err;
                });
        }
        else {
            const general = await this.generalize(input.scope, input.type, {
                summary,
                request,
            });
            const row = await this.prisma.featureRequest.create({
                data: {
                    type: input.type,
                    request: general
                        ? general.request.slice(0, feature_requests_store_1.REQUEST_MAX)
                        : request,
                    summary: (general && (0, feature_requests_store_1.cleanSummary)(general.summary)) || summary,
                    customers: {
                        create: {
                            ...this.linkData(input, request),
                            notifiedStatus: 'OPEN',
                        },
                    },
                },
                select: { id: true },
            });
            id = row.id;
            await this.queue.enqueue(id, input.type);
        }
        const video = input.video
            ? await this.prisma.requestVideo.create({
                data: {
                    featureRequestId: id,
                    liveSessionId: input.video.liveSessionId,
                    customerId,
                    startSec: Math.max(0, Math.round(input.video.startSec)),
                    endSec: input.video.endSec === null ? null : Math.round(input.video.endSec),
                },
                select: { id: true },
            })
            : null;
        const saved = await this.prisma.featureRequest.findUniqueOrThrow({
            where: { id },
            select: { summary: true, customers: { select: { customerId: true } } },
        });
        if (!recent)
            await this.queue.recompute();
        for (const c of saved.customers)
            change_feed_1.changeFeed.bump(c.customerId);
        change_feed_1.changeFeed.bump(customerId);
        if (joined && !recent)
            this.logger.log(`customer ${customerId} joined request #${id} (${saved.customers.length} people)`);
        return {
            id,
            summary: saved.summary,
            joined: joined && !recent,
            videoId: video?.id ?? null,
        };
    }
    async findSame(scope, type, incoming) {
        if (!this.openai.configured)
            return null;
        const candidates = await this.prisma.featureRequest.findMany({
            where: { type, status: { in: [...request_queue_util_1.QUEUED_STATUSES] } },
            orderBy: { id: 'desc' },
            take: request_match_util_1.MATCH_CANDIDATES,
            select: { id: true, summary: true, request: true },
        });
        if (!candidates.length)
            return null;
        try {
            const raw = await this.ask(scope, request_match_util_1.MATCH_SYSTEM, (0, request_match_util_1.matchPrompt)(type, incoming, candidates), request_match_util_1.MATCH_SCHEMA);
            return (0, request_match_util_1.parseMatch)(raw, candidates);
        }
        catch (err) {
            this.logger.warn(`request not compared: ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
    async generalize(scope, type, incoming) {
        if (!this.openai.configured)
            return null;
        try {
            const raw = await this.ask(scope, request_match_util_1.GENERAL_SYSTEM, (0, request_match_util_1.generalPrompt)(type, incoming), request_match_util_1.GENERAL_SCHEMA);
            return (0, request_match_util_1.parseGeneral)(raw);
        }
        catch (err) {
            this.logger.warn(`request not generalized: ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
    ask(scope, system, user, schema) {
        const model = this.config.get('OPENAI_ASSISTANT_MODEL')?.trim() || 'gpt-4.1';
        return (0, ai_usage_context_1.withAiUsage)({
            customerId: scope.customerId,
            bookId: scope.bookId,
            companyId: scope.companyId,
            feature: 'REQUESTS',
        }, () => this.openai.chat({
            model,
            system,
            user,
            jsonSchema: {
                name: schema.name,
                schema: schema.schema,
            },
            temperature: 0,
            timeoutMs: 45_000,
        }));
    }
    linkData(input, request) {
        return {
            customerId: input.scope.customerId,
            bookId: input.scope.bookId,
            companyId: input.scope.companyId,
            conversationId: input.conversationId,
            messageId: input.messageId,
            channel: input.channel.slice(0, 12),
            request,
        };
    }
    async statusOf(featureRequestId) {
        const r = await this.prisma.featureRequest.findUnique({
            where: { id: featureRequestId },
            select: { status: true },
        });
        return r?.status ?? 'OPEN';
    }
    async newestCommentId(featureRequestId) {
        const c = await this.prisma.featureRequestComment.findFirst({
            where: { featureRequestId, deletedAt: null },
            orderBy: { id: 'desc' },
            select: { id: true },
        });
        return c?.id ?? null;
    }
    link(featureRequestId, input, request) {
        return { featureRequestId, ...this.linkData(input, request) };
    }
};
exports.RequestFilerService = RequestFilerService;
exports.RequestFilerService = RequestFilerService = RequestFilerService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        openai_client_1.OpenAiClient,
        config_1.ConfigService,
        request_queue_service_1.RequestQueueService])
], RequestFilerService);
//# sourceMappingURL=request-filer.service.js.map