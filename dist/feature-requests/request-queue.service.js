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
var RequestQueueService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.RequestQueueService = void 0;
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../prisma/prisma.service");
const request_queue_util_1 = require("./request-queue.util");
let RequestQueueService = RequestQueueService_1 = class RequestQueueService {
    prisma;
    logger = new common_1.Logger(RequestQueueService_1.name);
    constructor(prisma) {
        this.prisma = prisma;
    }
    onApplicationBootstrap() {
        if (process.env.NODE_ENV === 'test')
            return;
        setTimeout(() => void this.recompute(), 20_000).unref();
    }
    async enqueue(requestId, type) {
        const live = await this.prisma.requestQueue.findFirst({
            where: { featureRequestId: requestId, deletedAt: null },
            select: { id: true },
        });
        if (!live)
            await this.prisma.requestQueue.create({
                data: { featureRequestId: requestId, type },
            });
    }
    async recompute() {
        try {
            await this.prisma.$transaction(async (tx) => {
                await tx.$queryRaw `SELECT GET_LOCK('cyg_request_queue', 10)`;
                try {
                    await recomputeIn(tx);
                }
                finally {
                    await tx.$queryRaw `SELECT RELEASE_LOCK('cyg_request_queue')`;
                }
            }, { timeout: 30_000 });
        }
        catch (err) {
            this.logger.warn(`queue not recomputed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
};
exports.RequestQueueService = RequestQueueService;
exports.RequestQueueService = RequestQueueService = RequestQueueService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], RequestQueueService);
async function recomputeIn(tx) {
    const rows = await tx.requestQueue.findMany({
        where: {
            deletedAt: null,
            featureRequest: { status: { in: [...request_queue_util_1.QUEUED_STATUSES] } },
        },
        select: {
            id: true,
            position: true,
            pinnedPosition: true,
            featureRequest: {
                select: {
                    type: true,
                    createdAt: true,
                    _count: { select: { customers: true } },
                },
            },
        },
    });
    const order = (0, request_queue_util_1.queueOrder)(rows.map((r) => ({
        id: r.id,
        type: r.featureRequest.type,
        people: r.featureRequest._count.customers,
        createdAt: r.featureRequest.createdAt,
        pinnedPosition: r.pinnedPosition,
    })));
    const current = new Map(rows.map((r) => [r.id, r.position]));
    for (const [i, id] of order.entries()) {
        if (current.get(id) !== i + 1)
            await tx.requestQueue.update({
                where: { id },
                data: { position: i + 1 },
            });
    }
}
//# sourceMappingURL=request-queue.service.js.map