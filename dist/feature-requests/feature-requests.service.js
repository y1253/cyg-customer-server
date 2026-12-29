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
var FeatureRequestsService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.FeatureRequestsService = void 0;
exports.removablePieceKeys = removablePieceKeys;
const promises_1 = require("fs/promises");
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const jwt_1 = require("@nestjs/jwt");
const schedule_1 = require("@nestjs/schedule");
const client_1 = require("@prisma/client");
const answer_html_1 = require("../mail/answer-html");
const change_feed_1 = require("../assistant/change-feed");
const books_1 = require("../bookkeeping/books");
const customer_messenger_service_1 = require("../messaging/customer-messenger.service");
const prisma_service_1 = require("../prisma/prisma.service");
const schedules_service_1 = require("../schedules/schedules.service");
const object_storage_service_1 = require("../storage/object-storage.service");
const voice_calls_service_1 = require("../voice/voice-calls.service");
const voice_util_1 = require("../voice/voice.util");
const feature_requests_store_1 = require("./feature-requests.store");
const request_filer_service_1 = require("./request-filer.service");
const request_queue_service_1 = require("./request-queue.service");
const request_attachments_1 = require("./request-attachments");
const video_range_1 = require("./video-range");
const BATCH = 20;
const VIDEO_LINK_TTL = '30m';
const VIDEO_TOKEN_TYPE = 'request-video';
const iso = (d) => d?.toISOString() ?? null;
const LINK_INCLUDE = {
    featureRequest: {
        include: {
            _count: { select: { customers: true } },
            queue: { where: { deletedAt: null }, select: { position: true } },
            comments: {
                where: { deletedAt: null },
                orderBy: { id: 'asc' },
                select: { id: true, text: true, createdAt: true },
            },
        },
    },
    attachments: {
        orderBy: { id: 'asc' },
        select: { id: true, filename: true, mimeType: true, sizeBytes: true },
    },
};
const NOTIFY_INCLUDE = {
    featureRequest: { select: { summary: true, staffNote: true } },
};
function removablePieceKeys(pieces) {
    return pieces
        .filter((p) => p.videoKey && p.videoKey !== p.liveSession.videoKey)
        .map((p) => p.videoKey);
}
function contactOf(raw) {
    return raw === 'CALL' || raw === 'SMS' || raw === 'EMAIL' ? raw : null;
}
function toView(l, book, defaultContact, videos, chat = { count: 0, unread: 0 }) {
    const r = l.featureRequest;
    return {
        id: r.id,
        summary: r.summary,
        request: l.request,
        status: r.status,
        type: r.type,
        staffNote: r.staffNote,
        comments: r.comments.map((c) => ({
            id: c.id,
            text: c.text,
            createdAt: c.createdAt.toISOString(),
        })),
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
        contactMethod: contactOf(l.contactMethod),
        defaultContact,
        writing: false,
        videos,
        attachments: l.attachments,
        chatCount: chat.count,
        chatUnread: chat.unread,
    };
}
function writingView(s, defaultContact) {
    return {
        id: -s.id,
        summary: 'Screen recording',
        request: '',
        status: 'OPEN',
        type: 'BUG',
        staffNote: null,
        comments: [],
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
        contactMethod: null,
        defaultContact,
        writing: true,
        videos: [],
        attachments: [],
        chatCount: 0,
        chatUnread: 0,
    };
}
let FeatureRequestsService = FeatureRequestsService_1 = class FeatureRequestsService {
    prisma;
    messenger;
    schedules;
    filer;
    queue;
    storage;
    jwt;
    voice;
    config;
    logger = new common_1.Logger(FeatureRequestsService_1.name);
    ticking = false;
    constructor(prisma, messenger, schedules, filer, queue, storage, jwt, voice, config) {
        this.prisma = prisma;
        this.messenger = messenger;
        this.schedules = schedules;
        this.filer = filer;
        this.queue = queue;
        this.storage = storage;
        this.jwt = jwt;
        this.voice = voice;
        this.config = config;
    }
    linkTo(requestId) {
        const base = this.config?.get('PUBLIC_BASE_URL')?.trim() ||
            'https://cygfinance.com';
        return (0, feature_requests_store_1.requestLink)(base, requestId);
    }
    async claimComments(linkId, requestId, seen) {
        const fresh = await this.prisma.featureRequestComment.findMany({
            where: {
                featureRequestId: requestId,
                deletedAt: null,
                id: { gt: seen ?? 0 },
            },
            orderBy: { id: 'asc' },
            select: { id: true, text: true },
        });
        if (!fresh.length)
            return [];
        const claimed = await this.prisma.featureRequestCustomer.updateMany({
            where: { id: linkId, notifiedCommentId: seen },
            data: { notifiedCommentId: fresh[fresh.length - 1].id },
        });
        return claimed.count ? fresh.map((c) => c.text) : [];
    }
    onModuleInit() {
        this.voice.outboundMissed$.subscribe(({ callSid, purpose, status }) => {
            if (purpose !== 'REQUEST_UPDATE')
                return;
            void this.callMissed(callSid, status).catch((err) => this.logger.error(`request status call ${callSid} fallback FAILED: ${err instanceof Error ? err.message : String(err)}`));
        });
    }
    async listForCustomer(customerId) {
        const [links, customer, recording] = await Promise.all([
            this.prisma.featureRequestCustomer.findMany({
                where: { customerId },
                orderBy: { id: 'desc' },
                take: 200,
                include: LINK_INCLUDE,
            }),
            this.prisma.customer.findUnique({
                where: { id: customerId },
                select: { preferredContact: true },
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
        const videos = links.length
            ? await this.prisma.requestVideo.findMany({
                where: {
                    customerId,
                    featureRequestId: { in: links.map((l) => l.featureRequestId) },
                },
                orderBy: { id: 'asc' },
                select: { id: true, featureRequestId: true, status: true },
            })
            : [];
        const videosOf = new Map();
        for (const v of videos) {
            const list = videosOf.get(v.featureRequestId) ?? [];
            list.push({ id: v.id, status: v.status });
            videosOf.set(v.featureRequestId, list);
        }
        const chats = await this.chatSummaries(links.map((l) => l.id));
        const defaultContact = (0, feature_requests_store_1.defaultContactMethod)(customer?.preferredContact ?? null);
        return [
            ...recording.map((s) => writingView(s, defaultContact)),
            ...links.map((l) => toView(l, l.bookId !== null ? (bookName.get(l.bookId) ?? null) : null, defaultContact, videosOf.get(l.featureRequestId) ?? [], chats.get(l.id))),
        ];
    }
    async chatSummaries(linkIds) {
        const out = new Map();
        if (!linkIds.length)
            return out;
        const rows = await this.prisma.requestChat.findMany({
            where: { featureRequestCustomerId: { in: linkIds }, deletedAt: null },
            select: { featureRequestCustomerId: true, direction: true, askerReadAt: true },
        });
        for (const r of rows) {
            const s = out.get(r.featureRequestCustomerId) ?? { count: 0, unread: 0 };
            s.count += 1;
            if (r.direction === 'OUT' && !r.askerReadAt)
                s.unread += 1;
            out.set(r.featureRequestCustomerId, s);
        }
        return out;
    }
    async ownLink(customerId, requestId) {
        const l = await this.prisma.featureRequestCustomer.findFirst({
            where: { customerId, featureRequestId: requestId },
            select: { id: true, featureRequestId: true },
        });
        if (!l)
            throw new common_1.NotFoundException('Request not found');
        return l;
    }
    async chatForCustomer(customerId, requestId) {
        const l = await this.ownLink(customerId, requestId);
        await this.prisma.requestChat.updateMany({
            where: { featureRequestCustomerId: l.id, direction: 'OUT', askerReadAt: null },
            data: { askerReadAt: new Date() },
        });
        const rows = await this.prisma.requestChat.findMany({
            where: { featureRequestCustomerId: l.id, deletedAt: null },
            orderBy: { id: 'asc' },
            select: { id: true, direction: true, text: true, createdAt: true },
        });
        return rows.map((r) => ({
            id: r.id,
            direction: r.direction === 'OUT' ? 'OUT' : 'IN',
            text: r.text,
            createdAt: r.createdAt.toISOString(),
        }));
    }
    async sendChatForCustomer(customerId, requestId, text) {
        const clean = text.trim().slice(0, 4000);
        if (!clean)
            throw new common_1.BadRequestException('Write a message first');
        const l = await this.ownLink(customerId, requestId);
        await this.prisma.requestChat.create({
            data: {
                featureRequestId: l.featureRequestId,
                featureRequestCustomerId: l.id,
                customerId,
                direction: 'IN',
                text: clean,
            },
        });
        return this.chatForCustomer(customerId, requestId);
    }
    async createForCustomer(customerId, input, files = []) {
        let filed;
        try {
            if (!(await (0, feature_requests_store_1.mayAddRequest)(this.prisma, customerId)))
                throw new common_1.HttpException(`You can send up to ${(0, feature_requests_store_1.requestsPerDay)()} requests a day. Please try again tomorrow.`, common_1.HttpStatus.TOO_MANY_REQUESTS);
            checkFiles(files, 0);
            const stored = await this.storeFiles(customerId, files);
            try {
                const summary = (0, feature_requests_store_1.cleanSummary)(input.summary);
                filed = await this.filer.file({
                    scope: { customerId, bookId: null, companyId: null },
                    channel: 'FORM',
                    conversationId: null,
                    messageId: null,
                    type: input.type ?? 'FEATURE',
                    summary,
                    request: input.request?.trim() || summary,
                });
                if (stored.length)
                    await this.saveOnLink(filed.id, customerId, stored);
            }
            catch (err) {
                await this.deleteKeys(stored.map((f) => f.storageKey));
                throw err;
            }
        }
        finally {
            await discardStaged(files);
        }
        const view = (await this.listForCustomer(customerId)).find((v) => v.id === filed.id);
        if (!view)
            throw new Error(`request #${filed.id} was not saved`);
        return view;
    }
    async addAttachments(customerId, requestId, files) {
        try {
            if (!files.length)
                throw new common_1.BadRequestException('Choose a file to add.');
            const link = await this.prisma.featureRequestCustomer.findUnique({
                where: {
                    featureRequestId_customerId: {
                        featureRequestId: requestId,
                        customerId,
                    },
                },
                select: { id: true, _count: { select: { attachments: true } } },
            });
            if (!link)
                throw new common_1.NotFoundException('Request not found');
            checkFiles(files, link._count.attachments);
            const stored = await this.storeFiles(customerId, files);
            try {
                await this.saveOnLink(requestId, customerId, stored);
            }
            catch (err) {
                await this.deleteKeys(stored.map((f) => f.storageKey));
                throw err;
            }
        }
        finally {
            await discardStaged(files);
        }
        change_feed_1.changeFeed.bump(customerId);
        const view = (await this.listForCustomer(customerId)).find((v) => v.id === requestId);
        if (!view)
            throw new common_1.NotFoundException('Request not found');
        return view;
    }
    async setContact(customerId, requestId, method) {
        const [link, customer] = await Promise.all([
            this.prisma.featureRequestCustomer.findUnique({
                where: {
                    featureRequestId_customerId: {
                        featureRequestId: requestId,
                        customerId,
                    },
                },
                select: { id: true },
            }),
            this.prisma.customer.findUnique({
                where: { id: customerId },
                select: { email: true, phoneE164: true },
            }),
        ]);
        if (!link || !customer)
            throw new common_1.NotFoundException('Request not found');
        if ((method === 'CALL' || method === 'SMS') && !customer.phoneE164)
            throw new common_1.BadRequestException('Add your phone number first.');
        if (method === 'EMAIL' && !customer.email)
            throw new common_1.BadRequestException('Add your email address first.');
        await this.prisma.featureRequestCustomer.update({
            where: { id: link.id },
            data: { contactMethod: method },
        });
        change_feed_1.changeFeed.bump(customerId);
        const view = (await this.listForCustomer(customerId)).find((v) => v.id === requestId);
        if (!view)
            throw new common_1.NotFoundException('Request not found');
        return view;
    }
    async removeAttachment(customerId, attachmentId) {
        const a = await this.ownAttachment(customerId, attachmentId);
        await this.prisma.featureRequestAttachment.delete({ where: { id: a.id } });
        await this.deleteKeys([a.storageKey]);
        change_feed_1.changeFeed.bump(customerId);
    }
    async attachmentFile(customerId, attachmentId) {
        const a = await this.ownAttachment(customerId, attachmentId);
        const head = await this.storage.head(a.storageKey);
        if (!head)
            throw new common_1.NotFoundException('This file is no longer available');
        return {
            stream: await this.storage.getStream(a.storageKey),
            size: head.size,
            mimeType: a.mimeType,
            filename: a.filename,
        };
    }
    async ownAttachment(customerId, attachmentId) {
        const a = await this.prisma.featureRequestAttachment.findFirst({
            where: { id: attachmentId, link: { customerId } },
            select: { id: true, storageKey: true, mimeType: true, filename: true },
        });
        if (!a)
            throw new common_1.NotFoundException('File not found');
        return a;
    }
    async storeFiles(customerId, files) {
        const stored = [];
        try {
            for (const f of files) {
                const name = (0, request_attachments_1.cleanFilename)(f.originalname);
                const type = (0, request_attachments_1.requestFileType)(f.originalname);
                if (!type)
                    throw new common_1.BadRequestException((0, request_attachments_1.REFUSED_FILE_TEXT)(name));
                const storageKey = (0, request_attachments_1.requestFileKey)(customerId, type.ext);
                await this.storage.putFile(storageKey, f.path, type.mime);
                stored.push({
                    storageKey,
                    filename: name,
                    mimeType: type.mime,
                    sizeBytes: f.size,
                });
            }
        }
        catch (err) {
            await this.deleteKeys(stored.map((s) => s.storageKey));
            throw err;
        }
        return stored;
    }
    async saveOnLink(requestId, customerId, stored) {
        if (!stored.length)
            return;
        const link = await this.prisma.featureRequestCustomer.findUniqueOrThrow({
            where: {
                featureRequestId_customerId: {
                    featureRequestId: requestId,
                    customerId,
                },
            },
            select: { id: true },
        });
        await this.prisma.featureRequestAttachment.createMany({
            data: stored.map((s) => ({ ...s, featureRequestCustomerId: link.id })),
        });
    }
    async deleteKeys(keys) {
        for (const key of keys)
            await this.storage
                .delete(key)
                .catch((err) => this.logger.warn(`request file ${key} not removed: ${err instanceof Error ? err.message : String(err)}`));
    }
    async removeForCustomer(customerId, id) {
        const outcome = await this.prisma.$transaction(async (tx) => {
            const links = await tx.featureRequestCustomer.findMany({
                where: { featureRequestId: id },
                orderBy: { id: 'asc' },
                select: { id: true, customerId: true, request: true },
            });
            const mine = links.find((l) => l.customerId === customerId);
            if (!mine)
                throw new common_1.NotFoundException('Request not found');
            const others = links.filter((l) => l !== mine);
            if (!others.length) {
                const pieces = await tx.requestVideo.findMany({
                    where: { featureRequestId: id, videoKey: { not: null } },
                    select: {
                        videoKey: true,
                        liveSession: { select: { videoKey: true } },
                    },
                });
                const files = await tx.featureRequestAttachment.findMany({
                    where: { link: { featureRequestId: id } },
                    select: { storageKey: true },
                });
                await tx.featureRequest.delete({ where: { id } });
                return {
                    deleted: 'REQUEST',
                    others: [],
                    keys: removablePieceKeys(pieces),
                    files: files.map((f) => f.storageKey),
                };
            }
            const files = await tx.featureRequestAttachment.findMany({
                where: { featureRequestCustomerId: mine.id },
                select: { storageKey: true },
            });
            await tx.featureRequestCustomer.delete({ where: { id: mine.id } });
            return {
                deleted: 'LINK',
                others: others.map((o) => o.customerId),
                keys: [],
                files: files.map((f) => f.storageKey),
            };
        });
        await this.deleteKeys(outcome.files);
        for (const key of outcome.keys)
            await this.storage
                .delete(key)
                .catch((err) => this.logger.warn(`request #${id}: video ${key} not removed: ${err instanceof Error ? err.message : String(err)}`));
        await this.queue.recompute();
        change_feed_1.changeFeed.bump(customerId);
        for (const c of outcome.others)
            change_feed_1.changeFeed.bump(c);
        this.logger.log(outcome.deleted === 'REQUEST'
            ? `customer ${customerId} deleted request #${id}`
            : `customer ${customerId} left request #${id} (${outcome.others.length} still on it)`);
        return { deleted: outcome.deleted };
    }
    async videoKeyOf(customerId, videoId) {
        const row = await this.prisma.requestVideo.findFirst({
            where: { id: videoId, customerId, status: 'DONE' },
            select: { videoKey: true },
        });
        if (!row?.videoKey)
            throw new common_1.NotFoundException('This video is not available');
        return row.videoKey;
    }
    async videoLink(customerId, videoId) {
        await this.videoKeyOf(customerId, videoId);
        const t = this.jwt.sign({ typ: VIDEO_TOKEN_TYPE, sub: customerId, v: videoId }, { expiresIn: VIDEO_LINK_TTL });
        return {
            url: `/api/feature-requests/videos/${videoId}?t=${encodeURIComponent(t)}`,
        };
    }
    async streamVideo(videoId, token, range, res) {
        let claims;
        try {
            claims = this.jwt.verify(token);
        }
        catch {
            throw new common_1.NotFoundException('This link has expired');
        }
        if (claims.typ !== VIDEO_TOKEN_TYPE ||
            typeof claims.sub !== 'number' ||
            claims.v !== videoId)
            throw new common_1.NotFoundException('This link is not valid');
        const key = await this.videoKeyOf(claims.sub, videoId);
        const head = await this.storage.head(key);
        if (!head)
            throw new common_1.NotFoundException('The video is gone');
        const r = (0, video_range_1.parseRange)(range, head.size);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'private, no-store');
        if (r === 'invalid') {
            res.status(416).setHeader('Content-Range', `bytes */${head.size}`);
            res.end();
            return;
        }
        if (r) {
            res.status(206);
            res.setHeader('Content-Range', `bytes ${r.start}-${r.end}/${head.size}`);
            res.setHeader('Content-Length', String(r.end - r.start + 1));
        }
        else {
            res.setHeader('Content-Length', String(head.size));
        }
        const body = await this.storage.getStream(key, r ?? undefined);
        await new Promise((resolve) => {
            body.on('error', () => {
                res.destroy();
                resolve();
            });
            res.on('close', () => {
                body.destroy();
                resolve();
            });
            body.pipe(res);
        });
    }
    async tick() {
        if (this.ticking)
            return;
        this.ticking = true;
        try {
            const due = await this.prisma.$queryRaw `SELECT frc.id, fr.status, frc.notifiedStatus
          FROM FeatureRequestCustomer frc
          JOIN FeatureRequest fr ON fr.id = frc.featureRequestId
         WHERE fr.status IN (${client_1.Prisma.join([...feature_requests_store_1.MESSAGE_STATUSES])})
           AND (frc.notifiedStatus IS NULL OR frc.notifiedStatus <> fr.status)
           AND frc.notifyError IS NULL
           AND frc.customerId IS NOT NULL
         ORDER BY frc.id ASC
         LIMIT ${BATCH}`;
            for (const d of due) {
                const claimed = await this.prisma.featureRequestCustomer.updateMany({
                    where: {
                        id: d.id,
                        notifiedStatus: d.notifiedStatus,
                        featureRequest: { status: d.status },
                    },
                    data: { notifiedStatus: d.status, notifiedAt: new Date() },
                });
                if (!claimed.count)
                    continue;
                const l = await this.prisma.featureRequestCustomer.findUniqueOrThrow({
                    where: { id: d.id },
                    include: NOTIFY_INCLUDE,
                });
                const comments = await this.claimComments(l.id, l.featureRequestId, l.notifiedCommentId);
                const error = await this.notify(l, d.status, false, comments).catch((err) => (err instanceof Error ? err.message : String(err)));
                const tag = `feature request #${l.featureRequestId} (customer ${l.customerId}, ${d.status})`;
                if (error) {
                    this.logger.warn(`${tag} not sent: ${error}`);
                    await this.prisma.featureRequestCustomer.update({
                        where: { id: l.id },
                        data: { notifyError: error.slice(0, 512) },
                    });
                }
                else {
                    this.logger.log(`${tag}: customer told`);
                }
            }
            await this.commentTick();
            await this.chatTick();
        }
        catch (err) {
            this.logger.error(`feature request tick failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        finally {
            this.ticking = false;
        }
    }
    async commentTick() {
        const due = await this.prisma.$queryRaw `SELECT frc.id
        FROM FeatureRequestCustomer frc
        JOIN FeatureRequestComment c
          ON c.featureRequestId = frc.featureRequestId AND c.deletedAt IS NULL
       WHERE frc.customerId IS NOT NULL
         AND frc.notifyError IS NULL
       GROUP BY frc.id, frc.notifiedCommentId
      HAVING MAX(c.id) > COALESCE(frc.notifiedCommentId, 0)
       ORDER BY frc.id ASC
       LIMIT ${BATCH}`;
        for (const d of due) {
            const l = await this.prisma.featureRequestCustomer.findUniqueOrThrow({
                where: { id: Number(d.id) },
                include: NOTIFY_INCLUDE,
            });
            const comments = await this.claimComments(l.id, l.featureRequestId, l.notifiedCommentId);
            if (!comments.length)
                continue;
            const error = await this.notify(l, null, true, comments).catch((err) => (err instanceof Error ? err.message : String(err)));
            const tag = `feature request #${l.featureRequestId} (customer ${l.customerId}, comment)`;
            if (error) {
                this.logger.warn(`${tag} not sent: ${error}`);
                await this.prisma.featureRequestCustomer.update({
                    where: { id: l.id },
                    data: { notifyError: error.slice(0, 512) },
                });
            }
            else {
                this.logger.log(`${tag}: customer told`);
            }
        }
    }
    async chatTick() {
        const due = await this.prisma.requestChat.findMany({
            where: {
                direction: 'OUT',
                customerId: { not: null },
                notifiedAt: null,
                notifyError: null,
                deletedAt: null,
            },
            orderBy: { id: 'asc' },
            take: BATCH * 5,
            select: { id: true, featureRequestCustomerId: true },
        });
        const byLink = new Map();
        for (const d of due) {
            const ids = byLink.get(d.featureRequestCustomerId) ?? [];
            ids.push(d.id);
            byLink.set(d.featureRequestCustomerId, ids);
        }
        for (const [linkId, ids] of byLink) {
            const stamp = new Date();
            const claimed = await this.prisma.requestChat.updateMany({
                where: { id: { in: ids }, notifiedAt: null },
                data: { notifiedAt: stamp },
            });
            if (!claimed.count)
                continue;
            const rows = await this.prisma.requestChat.findMany({
                where: { id: { in: ids }, notifiedAt: stamp },
                orderBy: { id: 'asc' },
                select: { id: true, text: true },
            });
            if (!rows.length)
                continue;
            const l = await this.prisma.featureRequestCustomer.findUnique({
                where: { id: linkId },
                include: NOTIFY_INCLUDE,
            });
            if (!l)
                continue;
            const error = await this.notify(l, null, true, [], rows.map((r) => r.text)).catch((err) => err instanceof Error ? err.message : String(err));
            const tag = `feature request #${l.featureRequestId} (customer ${l.customerId}, chat)`;
            if (error) {
                this.logger.warn(`${tag} not sent: ${error}`);
                await this.prisma.requestChat.updateMany({
                    where: { id: { in: rows.map((r) => r.id) } },
                    data: { notifyError: error.slice(0, 512) },
                });
            }
            else {
                this.logger.log(`${tag}: customer told`);
            }
        }
    }
    async notify(l, status, noCall = false, comments = [], chat = []) {
        const customerId = l.customerId;
        if (customerId === null)
            return 'A staff request is never messaged.';
        const customer = await this.prisma.customer.findFirst({
            where: { id: customerId, deletedAt: null },
            select: { email: true, phoneE164: true, preferredContact: true },
        });
        if (!customer)
            return 'The customer account no longer exists.';
        const conversation = l.conversationId
            ? await this.prisma.aiConversation.findUnique({
                where: { id: l.conversationId },
                select: { channel: true, peer: true },
            })
            : null;
        const method = contactOf(l.contactMethod) ??
            (0, feature_requests_store_1.defaultContactMethod)(customer.preferredContact);
        const targets = (0, feature_requests_store_1.statusTargets)(method, { email: customer.email, phone: customer.phoneE164 }, {
            sms: this.messenger.smsConfigured,
            call: !noCall && method === 'CALL' && (await this.voice.canCall()),
        }, {
            channel: conversation?.channel ?? 'BOT',
            peer: conversation?.peer ?? null,
        });
        if (!targets.length)
            return 'No email address or phone number to send to.';
        const textOf = (link) => chat.length
            ? (0, feature_requests_store_1.featureChatText)(l.featureRequest.summary, chat, link)
            : status === null
                ? (0, feature_requests_store_1.featureCommentText)(l.featureRequest.summary, comments, link)
                : (0, feature_requests_store_1.featureStatusText)(status, l.featureRequest.summary, l.featureRequest.staffNote, { comments, link });
        const link = this.linkTo(l.featureRequestId);
        const message = {
            subject: chat.length
                ? feature_requests_store_1.FEATURE_CHAT_SUBJECT
                : status === null
                    ? feature_requests_store_1.FEATURE_COMMENT_SUBJECT
                    : (0, feature_requests_store_1.featureStatusSubject)(status),
            text: textOf(link),
            spoken: textOf(null),
        };
        const errors = [];
        for (const target of targets) {
            const error = await this.sendTo(l, customerId, target, message);
            if (error === null)
                return null;
            errors.push(error);
        }
        return errors.join(' Then: ');
    }
    async sendTo(l, customerId, target, message) {
        const { text } = message;
        if (target.channel === 'CALL') {
            const scope = l.bookId !== null
                ? { customerId, bookId: l.bookId, companyId: l.companyId }
                : await (0, books_1.ensureDefaultBook)(this.prisma, customerId);
            const placed = await this.voice.callCustomer({
                scope,
                peer: target.to,
                purpose: 'REQUEST_UPDATE',
                script: (0, voice_util_1.spokenScript)(message.spoken),
            });
            if ('error' in placed)
                return `The call was not placed (${placed.error}).`;
            await this.prisma.featureRequestCustomer.update({
                where: { id: l.id },
                data: { notifyCallSid: placed.callSid },
            });
            return null;
        }
        if (target.channel === 'SMS') {
            const outcome = await this.messenger.send({
                channel: 'SMS',
                to: target.to,
                body: text,
                meta: {
                    customerId,
                    bookId: l.bookId,
                    companyId: l.companyId,
                    purpose: 'FEATURE_DONE',
                },
            });
            if (outcome !== 'sent')
                return `The text was not sent (${outcome}).`;
            if (l.bookId !== null) {
                await this.schedules.logText({
                    customerId,
                    bookId: l.bookId,
                    companyId: l.companyId,
                }, target.to, text);
            }
            return null;
        }
        return this.schedules.email(target.to, {
            subject: message.subject,
            text,
            html: (0, answer_html_1.answerHtml)(text),
            attachments: [],
        });
    }
    async callMissed(callSid, status) {
        const l = await this.prisma.featureRequestCustomer.findFirst({
            where: { notifyCallSid: callSid },
            include: NOTIFY_INCLUDE,
        });
        if (!l?.notifiedStatus)
            return;
        const claimed = await this.prisma.featureRequestCustomer.updateMany({
            where: { id: l.id, notifyCallSid: callSid },
            data: { notifyCallSid: null },
        });
        if (!claimed.count)
            return;
        const error = await this.notify(l, l.notifiedStatus, true).catch((err) => (err instanceof Error ? err.message : String(err)));
        const tag = `feature request #${l.featureRequestId} (customer ${l.customerId}, ${l.notifiedStatus})`;
        if (error) {
            this.logger.warn(`${tag}: call ${status}, fallback not sent: ${error}`);
            await this.prisma.featureRequestCustomer.update({
                where: { id: l.id },
                data: { notifyError: `The call was not answered. ${error}`.slice(0, 512) },
            });
        }
        else {
            this.logger.log(`${tag}: call ${status}, told by text / email instead`);
        }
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
    __param(8, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        customer_messenger_service_1.CustomerMessenger,
        schedules_service_1.SchedulesService,
        request_filer_service_1.RequestFilerService,
        request_queue_service_1.RequestQueueService,
        object_storage_service_1.ObjectStorageService,
        jwt_1.JwtService,
        voice_calls_service_1.VoiceCallsService,
        config_1.ConfigService])
], FeatureRequestsService);
function checkFiles(files, already) {
    if (already + files.length > request_attachments_1.MAX_FILES_PER_LINK)
        throw new common_1.BadRequestException(`A request can have up to ${request_attachments_1.MAX_FILES_PER_LINK} files.`);
    for (const f of files)
        if (!(0, request_attachments_1.requestFileType)(f.originalname))
            throw new common_1.BadRequestException((0, request_attachments_1.REFUSED_FILE_TEXT)((0, request_attachments_1.cleanFilename)(f.originalname)));
}
async function discardStaged(files) {
    await Promise.all(files.map((f) => (0, promises_1.unlink)(f.path).catch(() => undefined)));
}
//# sourceMappingURL=feature-requests.service.js.map