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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
var LiveService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.LiveService = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const jwt_1 = require("@nestjs/jwt");
const child_process_1 = require("child_process");
const crypto_1 = require("crypto");
const fs_1 = require("fs");
const os_1 = require("os");
const path_1 = require("path");
const ffmpeg_static_1 = __importDefault(require("ffmpeg-static"));
const openai_client_1 = require("../ai/openai.client");
const ai_usage_context_1 = require("../ai/ai-usage.context");
const ai_usage_service_1 = require("../ai-usage/ai-usage.service");
const assistant_service_1 = require("../assistant/assistant.service");
const change_feed_1 = require("../assistant/change-feed");
const strong_ai_guide_1 = require("../assistant/strong-ai-guide");
const books_1 = require("../bookkeeping/books");
const comm_usage_service_1 = require("../comm-usage/comm-usage.service");
const feature_requests_store_1 = require("../feature-requests/feature-requests.store");
const request_filer_service_1 = require("../feature-requests/request-filer.service");
const signalwire_client_1 = require("../messaging/signalwire.client");
const prisma_service_1 = require("../prisma/prisma.service");
const object_storage_service_1 = require("../storage/object-storage.service");
const voice_calls_service_1 = require("../voice/voice-calls.service");
const voice_util_1 = require("../voice/voice.util");
const live_recording_1 = require("./live-recording");
const live_run_1 = require("./live-run");
const live_util_1 = require("./live.util");
const session_requests_util_1 = require("./session-requests.util");
const CALLS_URL = 'https://api.openai.com/v1/realtime/calls';
const str = (v) => (typeof v === 'string' ? v : '');
let LiveService = LiveService_1 = class LiveService {
    prisma;
    config;
    assistant;
    openai;
    storage;
    usageService;
    voice;
    filer;
    signalwire;
    jwt;
    commUsage;
    logger = new common_1.Logger(LiveService_1.name);
    sockets = new Map();
    runs = new Map();
    finishing = new Map();
    recordings = new Map();
    calls = new Map();
    statusSub = null;
    pending = new Map();
    constructor(prisma, config, assistant, openai, storage, usageService, voice, filer, signalwire, jwt, commUsage) {
        this.prisma = prisma;
        this.config = config;
        this.assistant = assistant;
        this.openai = openai;
        this.storage = storage;
        this.usageService = usageService;
        this.voice = voice;
        this.filer = filer;
        this.signalwire = signalwire;
        this.jwt = jwt;
        this.commUsage = commUsage;
    }
    async onModuleInit() {
        this.statusSub = this.voice.otherCallStatus$.subscribe((s) => this.onCallStatus(s.callSid, s.status, s.durationSec));
        await this.prisma.liveSession
            .updateMany({
            where: { status: { in: ['ACTIVE', 'PROCESSING'] }, userId: null },
            data: {
                status: 'FAILED',
                error: 'The server restarted during the session.',
                endedAt: new Date(),
            },
        })
            .catch(() => undefined);
    }
    onModuleDestroy() {
        this.statusSub?.unsubscribe();
        for (const run of this.runs.values())
            run.close();
        for (const rec of this.recordings.values())
            clearTimeout(rec.timer);
    }
    get key() {
        return this.config.get('OPENAI_API_KEY')?.trim() || null;
    }
    addSocket(s) {
        const set = this.sockets.get(s.customerId) ?? new Set();
        set.add(s);
        this.sockets.set(s.customerId, set);
    }
    removeSocket(s) {
        this.sockets.get(s.customerId)?.delete(s);
        if (!this.sockets.get(s.customerId)?.size)
            this.sockets.delete(s.customerId);
        const rec = s.recordingFor !== null ? this.recordings.get(s.recordingFor) : undefined;
        if (rec) {
            void rec.recording.end();
            this.endRecording(rec, 'the tab was closed');
        }
        else if (s.recordingFor !== null) {
            const run = this.runOf(s.recordingFor);
            if (run) {
                void run.endRecording();
                this.ended(run, 'the tab was closed');
            }
        }
    }
    broadcast(customerId, msg) {
        const text = JSON.stringify(msg);
        for (const s of this.sockets.get(customerId) ?? []) {
            if (s.ws.readyState === 1)
                s.ws.send(text);
        }
    }
    runOf(id) {
        return this.runs.get(id) ?? this.finishing.get(id);
    }
    onMessage(s, msg) {
        const sessionId = Number(msg.sessionId);
        const rec = this.recordings.get(sessionId);
        if (rec && rec.customerId === s.customerId) {
            if (msg.type === 'rec-start' && !rec.ending) {
                s.recordingFor = rec.id;
                rec.recording.markStart();
            }
            else if (msg.type === 'rec-end')
                void rec.recording.end();
            else if (msg.type === 'stop')
                this.endRecording(rec, 'they stopped it');
            return;
        }
        const run = this.runOf(sessionId);
        if (msg.type === 'result') {
            const id = typeof msg.requestId === 'string' ? msg.requestId : '';
            const p = this.pending.get(id);
            if (p && p.customerId === s.customerId) {
                clearTimeout(p.timer);
                this.pending.delete(id);
                p.resolve(msg.result ?? null);
            }
            return;
        }
        if (!run || run.customerId !== s.customerId)
            return;
        if (run.ending && msg.type !== 'rec-end')
            return;
        switch (msg.type) {
            case 'connected':
                run.greet();
                return;
            case 'pointer':
                run.onPointer(msg.pointer);
                return;
            case 'page':
                run.onPage(msg.page);
                return;
            case 'frame':
                run.onFrame(msg.frame);
                return;
            case 'rec-start':
                s.recordingFor = run.id;
                run.recording.markStart();
                return;
            case 'rec-end':
                void run.endRecording();
                return;
            case 'stop':
                this.ended(run, 'the customer stopped it');
                return;
            default:
                return;
        }
    }
    onBinary(s, chunk) {
        if (s.recordingFor === null)
            return;
        const rec = this.recordings.get(s.recordingFor);
        if (rec) {
            if (rec.customerId === s.customerId)
                rec.recording.write(chunk);
            return;
        }
        const run = this.runOf(s.recordingFor);
        if (run && run.customerId === s.customerId)
            run.onRecording(chunk);
    }
    command(run, action, timeoutMs) {
        if (!this.sockets.get(run.customerId)?.size)
            return Promise.resolve(null);
        const requestId = (0, crypto_1.randomUUID)();
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.pending.delete(requestId);
                resolve(null);
            }, timeoutMs);
            this.pending.set(requestId, {
                customerId: run.customerId,
                resolve,
                timer,
            });
            this.broadcast(run.customerId, {
                type: 'command',
                sessionId: run.id,
                requestId,
                command: action,
            });
        });
    }
    async bookFacts(scope) {
        const book = { customerId: scope.customerId, bookId: scope.bookId };
        const [byStatus, problems, unnamedRows, uncategorizedRows, files, banks] = await Promise.all([
            this.prisma.bankStatement.groupBy({
                by: ['status'],
                where: { ...book, deletedAt: null },
                _count: { _all: true },
            }),
            this.prisma.statementError
                .findMany({
                where: { ...book, resolvedAt: null },
                select: { statementId: true },
                distinct: ['statementId'],
            })
                .then(async (rows) => rows.length
                ? this.prisma.bankStatement.count({
                    where: {
                        id: { in: rows.map((r) => r.statementId) },
                        deletedAt: null,
                        status: 'DONE',
                    },
                })
                : 0),
            this.prisma.bankTransaction.count({
                where: {
                    ...book,
                    splitOfId: null,
                    name: null,
                    statement: { deletedAt: null, status: 'DONE' },
                },
            }),
            this.prisma.bankTransaction.count({
                where: {
                    ...book,
                    offsetAccount: 'Uncategorized',
                    statement: { deletedAt: null, status: 'DONE' },
                },
            }),
            this.prisma.transactionAttachment.count({
                where: {
                    ...book,
                    deletedAt: null,
                    status: { in: ['UNMATCHED', 'FAILED'] },
                },
            }),
            this.prisma.plaidItem.count({
                where: {
                    ...book,
                    deletedAt: null,
                    status: { in: ['LOGIN_REQUIRED', 'ERROR'] },
                },
            }),
        ]);
        const count = (...statuses) => byStatus
            .filter((g) => statuses.includes(g.status))
            .reduce((s, g) => s + g._count._all, 0);
        return {
            statements: count('UPLOADED', 'PENDING', 'PROCESSING', 'DONE', 'FAILED', 'NEEDS_REVIEW'),
            uploaded: count('UPLOADED'),
            reading: count('PENDING', 'PROCESSING'),
            withProblems: count('FAILED', 'NEEDS_REVIEW') + problems,
            unnamedRows,
            uncategorizedRows,
            filesWaiting: files,
            banksToSignIn: banks,
        };
    }
    async tool(run, name, args) {
        if (name === 'book_status') {
            const facts = await this.bookFacts(run.scope);
            return JSON.stringify({ nextSteps: (0, live_util_1.nextSteps)(facts), counts: facts });
        }
        if (name === 'lookup_help') {
            const hits = (0, live_util_1.guideHits)(strong_ai_guide_1.STRONG_APP_GUIDE, str(args.question));
            return JSON.stringify(hits
                ? { guide: hits }
                : { guide: null, note: 'Nothing in the guide matches.' });
        }
        if (name === 'request_feature') {
            const summary = (0, feature_requests_store_1.cleanSummary)(str(args.summary));
            const request = str(args.request).trim().slice(0, feature_requests_store_1.REQUEST_MAX);
            if (!summary && !request)
                return JSON.stringify({ error: 'Say what they want.' });
            const type = (0, feature_requests_store_1.cleanType)(args.type);
            const filed = await this.filer.file({
                scope: run.scope,
                channel: 'LIVE',
                conversationId: null,
                messageId: null,
                type,
                summary,
                request,
            });
            if (!run.filed.some((f) => f.id === filed.id))
                run.filed.push({ id: filed.id, t: run.elapsed, type, summary: filed.summary });
            run.note('ACTION', `filed the request “${summary || request.slice(0, 80)}”${filed.joined ? ' (others asked for it too)' : ''}`);
            change_feed_1.changeFeed.bump(run.customerId);
            return JSON.stringify({
                ok: true,
                requestId: filed.id,
                alreadyAskedByOthers: filed.joined,
                note: `Saved${filed.joined ? ' — others already asked for the same, so they were added to it' : ''}. They can follow it, and its place in line, under Building together; the team will watch this part of the session.`,
            });
        }
        return JSON.stringify({ error: `unknown tool ${name}` });
    }
    usage(run, kind, usage) {
        if (!usage)
            return;
        this.usageService.recordFor({
            customerId: run.customerId,
            bookId: run.scope.bookId,
            companyId: run.scope.companyId,
            feature: 'LIVE',
        }, run.model, kind, usage, 0);
    }
    ended(run, reason) {
        if (!this.runs.has(run.id))
            return;
        this.runs.delete(run.id);
        this.finishing.set(run.id, run);
        run.close();
        if (run.voice === 'PHONE')
            this.endCall(run.callSid, run.phone);
        else
            void this.hangUp(run.callId);
        this.broadcast(run.customerId, {
            type: 'ended',
            sessionId: run.id,
            reason,
        });
        this.logger.log(`session ${run.id} ended (${reason}), ${run.elapsed}s`);
        void this.finish(run)
            .catch((err) => this.logger.error(`session ${run.id} not finished: ${err instanceof Error ? err.message : String(err)}`))
            .finally(() => this.finishing.delete(run.id));
    }
    async start(customerId, input) {
        if (input.voice === 'PHONE')
            return this.startByPhone(customerId, input);
        if (!input.sdp)
            throw new common_1.BadRequestException('The browser sent no audio offer.');
        const sdp = input.sdp;
        const { key, scope } = await this.liveGuards(customerId, input.bookId);
        for (const run of [...this.runs.values()]) {
            if (run.customerId === customerId)
                this.ended(run, 'a new session started');
        }
        const [customer, book, settings] = await Promise.all([
            this.prisma.customer.findUnique({
                where: { id: customerId },
                select: { name: true },
            }),
            this.prisma.book.findUnique({
                where: { id: scope.bookId },
                select: { name: true },
            }),
            this.voice.settings(),
        ]);
        const model = this.config.get('OPENAI_REALTIME_MODEL')?.trim() ||
            voice_util_1.DEFAULT_REALTIME_MODEL;
        const row = await this.prisma.liveSession.create({
            data: {
                customerId,
                bookId: scope.bookId,
                companyId: scope.companyId,
                voiceChannel: 'WEB',
                voiceProvider: 'OPENAI_REALTIME',
                voiceModel: model,
            },
        });
        const instructions = (0, live_util_1.liveInstructions)({
            customerName: customer?.name ?? '',
            language: (0, voice_util_1.languageName)(settings.language),
            bookName: book?.name ?? null,
        });
        const form = new FormData();
        form.set('sdp', sdp);
        form.set('session', JSON.stringify((0, live_util_1.liveSessionConfig)({
            model,
            instructions,
            voice: settings.voice,
            tools: live_util_1.LIVE_TOOLS,
        })));
        let answer;
        let callId;
        try {
            const res = await fetch(CALLS_URL, {
                method: 'POST',
                headers: { Authorization: `Bearer ${key}` },
                body: form,
                signal: AbortSignal.timeout(20_000),
            });
            answer = await res.text();
            if (!res.ok)
                throw new Error(`OpenAI ${res.status}: ${answer.slice(0, 300)}`);
            callId = (0, live_util_1.callIdFromLocation)(res.headers.get('location'));
            if (!callId)
                throw new Error('OpenAI sent no call id');
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger.warn(`session ${row.id}: call not opened — ${message}`);
            await this.prisma.liveSession.update({
                where: { id: row.id },
                data: {
                    status: 'FAILED',
                    endedAt: new Date(),
                    error: message.slice(0, 512),
                },
            });
            throw new common_1.BadGatewayException('The live assistant could not start. Try again.');
        }
        const first = (customer?.name ?? '').trim().split(/\s+/)[0] || 'them';
        const run = new live_run_1.LiveRun(row.id, customerId, scope, callId, model, (0, path_1.join)((0, os_1.tmpdir)(), `cyg-live-${row.id}.webm`), this, `Greet ${first} by first name in one short sentence, say you can see their screen now, and ask what they would like to show you.`);
        this.runs.set(row.id, run);
        await this.prisma.liveSession.update({
            where: { id: row.id },
            data: { realtimeCallId: callId },
        });
        run.connect(key);
        this.logger.log(`session ${row.id} started for customer ${customerId} (${callId})`);
        return { sessionId: row.id, sdp: answer };
    }
    async liveGuards(customerId, bookId) {
        const key = this.key;
        if (!this.assistant.enabled || !key)
            throw new common_1.ServiceUnavailableException('Live assistance is not available right now.');
        if (await this.assistant.isOverLimit(customerId))
            throw new common_1.HttpException((await this.assistant.limitLine(customerId)) ??
                'You reached today’s limit of AI help. Try again tomorrow.', common_1.HttpStatus.TOO_MANY_REQUESTS);
        if (this.activeRecording(customerId))
            throw new common_1.ConflictException('Stop your screen recording first, then start live assistance.');
        const scope = bookId
            ? await (0, books_1.ownBook)(this.prisma, customerId, bookId)
            : await (0, books_1.ensureDefaultBook)(this.prisma, customerId);
        return { key, scope };
    }
    async startByPhone(customerId, input) {
        const { key, scope } = await this.liveGuards(customerId, input.bookId);
        const line = await this.phoneGuards(customerId);
        for (const run of [...this.runs.values()]) {
            if (run.customerId === customerId)
                this.ended(run, 'a new session started');
        }
        const [customer, book, settings] = await Promise.all([
            this.prisma.customer.findUnique({
                where: { id: customerId },
                select: { name: true },
            }),
            this.prisma.book.findUnique({
                where: { id: scope.bookId },
                select: { name: true },
            }),
            this.voice.settings(),
        ]);
        const model = this.config.get('OPENAI_REALTIME_MODEL')?.trim() ||
            voice_util_1.DEFAULT_REALTIME_MODEL;
        const row = await this.prisma.liveSession.create({
            data: {
                customerId,
                bookId: scope.bookId,
                companyId: scope.companyId,
                voiceChannel: 'PHONE',
                voiceProvider: 'SIGNALWIRE+OPENAI',
                voiceModel: model,
                phoneNumber: line.to,
            },
        });
        const first = (customer?.name ?? '').trim().split(/\s+/)[0] || 'them';
        const run = new live_run_1.LiveRun(row.id, customerId, scope, '', model, (0, path_1.join)((0, os_1.tmpdir)(), `cyg-live-${row.id}.webm`), this, `Greet ${first} by first name in one short sentence, say this is CYG Finance's live assistant calling, that you can see their screen now, and ask what they would like to show you.`, 'PHONE');
        this.runs.set(row.id, run);
        run.connect(key, undefined, (0, live_util_1.liveSessionConfig)({
            model,
            instructions: (0, live_util_1.liveInstructions)({
                customerName: customer?.name ?? '',
                language: (0, voice_util_1.languageName)(settings.language),
                bookName: book?.name ?? null,
                phone: true,
            }),
            voice: settings.voice,
            tools: live_util_1.LIVE_TOOLS,
            phone: true,
        }));
        try {
            run.callSid = await this.dial(row.id, scope, line, (token) => (0, voice_util_1.connectStreamLaml)(this.voice.liveStreamUrl(), { token }));
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger.warn(`session ${row.id}: call not placed — ${message}`);
            this.runs.delete(row.id);
            run.close();
            await this.prisma.liveSession.update({
                where: { id: row.id },
                data: {
                    status: 'FAILED',
                    endedAt: new Date(),
                    error: message.slice(0, 512),
                },
            });
            throw new common_1.BadGatewayException('We could not call your phone. Try again.');
        }
        this.logger.log(`session ${row.id} started for customer ${customerId} by phone (${run.callSid})`);
        return { sessionId: row.id, sdp: null };
    }
    async phoneGuards(customerId) {
        const customer = await this.prisma.customer.findFirst({
            where: { id: customerId, deletedAt: null },
            select: { phoneE164: true },
        });
        if (!customer?.phoneE164)
            throw new common_1.BadRequestException('Add your phone number first.');
        if (!(await this.voice.canCall()))
            throw new common_1.ServiceUnavailableException('Phone calls are not available right now. Use this computer instead.');
        if (await this.voice.planRefusal(customerId))
            throw new common_1.HttpException('Phone calls are not included in your plan right now. Use this computer instead.', common_1.HttpStatus.FORBIDDEN);
        const from = await this.voice.fromNumber();
        if (!from)
            throw new common_1.ServiceUnavailableException('Phone calls are not available right now. Use this computer instead.');
        return { to: customer.phoneE164, from };
    }
    async dial(sessionId, scope, line, laml) {
        const token = this.jwt.sign({ typ: live_util_1.LIVE_PHONE_TOKEN_TYPE, sub: scope.customerId, sid: sessionId }, {
            secret: this.config.getOrThrow('CUSTOMER_JWT_SECRET'),
            expiresIn: 600,
        });
        const callSid = await this.signalwire.createCall({
            to: line.to,
            from: line.from,
            laml: laml(token),
            statusCallback: this.voice.statusUrl(),
            record: false,
            timeoutSec: live_util_1.LIVE_RING_SECONDS,
        });
        this.calls.set(callSid, sessionId);
        await this.prisma.liveSession.update({
            where: { id: sessionId },
            data: { callSid },
        });
        this.commUsage?.callStarted({
            customerId: scope.customerId,
            bookId: scope.bookId,
            companyId: scope.companyId,
            callSid,
            direction: 'OUT',
            purpose: this.recordings.has(sessionId) ? 'LIVE_RECORD' : 'LIVE',
            from: line.from,
            to: line.to,
        });
        this.broadcast(scope.customerId, {
            type: 'phone',
            sessionId,
            state: 'ringing',
        });
        return callSid;
    }
    endCall(callSid, line) {
        line?.close();
        if (!callSid)
            return;
        void this.signalwire.hangup(callSid);
        if (line?.startedAt)
            this.commUsage?.callEnded(callSid, {
                durationSec: Math.round((Date.now() - line.startedAt) / 1000),
                recorded: false,
            });
    }
    verifyPhone(token) {
        if (!token)
            return null;
        try {
            const c = this.jwt.verify(token, {
                secret: this.config.getOrThrow('CUSTOMER_JWT_SECRET'),
            });
            return c.typ === live_util_1.LIVE_PHONE_TOKEN_TYPE &&
                typeof c.sub === 'number' &&
                typeof c.sid === 'number'
                ? c
                : null;
        }
        catch {
            return null;
        }
    }
    phoneStarted(line, token) {
        const claims = this.verifyPhone(token);
        const run = claims ? this.runs.get(claims.sid) : undefined;
        if (claims &&
            run &&
            run.customerId === claims.sub &&
            run.voice === 'PHONE' &&
            !run.phone) {
            line.onStop = () => this.ended(run, 'they hung up');
            run.attachPhone(line);
            this.broadcast(run.customerId, {
                type: 'phone',
                sessionId: run.id,
                state: 'answered',
            });
            return;
        }
        const rec = claims ? this.recordings.get(claims.sid) : undefined;
        if (claims &&
            rec &&
            rec.customerId === claims.sub &&
            rec.voice === 'PHONE' &&
            !rec.phone &&
            !rec.ending) {
            rec.phone = line;
            line.onStop = () => this.endRecording(rec, 'they hung up');
            this.broadcast(rec.customerId, {
                type: 'phone',
                sessionId: rec.id,
                state: 'answered',
            });
            return;
        }
        line.close();
        if (line.callSid)
            void this.signalwire.hangup(line.callSid);
    }
    onCallStatus(callSid, status, durationSec) {
        if (status !== 'COMPLETED' && status !== 'NO_ANSWER' && status !== 'FAILED')
            return;
        const sessionId = this.calls.get(callSid);
        if (sessionId === undefined)
            return;
        this.calls.delete(callSid);
        if (durationSec !== null)
            this.commUsage?.callEnded(callSid, { durationSec, recorded: false });
        const run = this.runs.get(sessionId);
        if (run) {
            if (!run.phone)
                this.broadcast(run.customerId, {
                    type: 'phone',
                    sessionId,
                    state: 'no-answer',
                });
            this.ended(run, run.phone ? 'they hung up' : 'no-answer');
            return;
        }
        const rec = this.recordings.get(sessionId);
        if (!rec || rec.ending)
            return;
        if (rec.phone)
            this.endRecording(rec, 'they hung up');
        else
            this.broadcast(rec.customerId, {
                type: 'phone',
                sessionId,
                state: 'no-answer',
            });
    }
    stop(customerId, sessionId) {
        const rec = this.recordings.get(sessionId);
        if (rec && rec.customerId === customerId) {
            this.endRecording(rec, 'they stopped it');
            return;
        }
        const run = this.runs.get(sessionId);
        if (run && run.customerId === customerId)
            this.ended(run, 'the customer stopped it');
    }
    async hangUp(callId) {
        const key = this.key;
        if (!key)
            return;
        await fetch(`${CALLS_URL}/${encodeURIComponent(callId)}/hangup`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}` },
            signal: AbortSignal.timeout(10_000),
        }).catch(() => undefined);
    }
    async finish(run) {
        const durationSec = run.elapsed;
        await this.prisma.liveSession.update({
            where: { id: run.id },
            data: {
                status: 'PROCESSING',
                endedAt: new Date(),
                durationSec,
                transcript: (0, live_util_1.transcriptText)(run.transcript),
            },
        });
        change_feed_1.changeFeed.bump(run.customerId);
        await run.waitForRecording();
        let videoError = null;
        let video = null;
        const audio = await this.callAudio(run.id, run.phone, run.recordingPath, run.recording.startedAt);
        if (run.hasRecording) {
            try {
                video = await this.makeVideo(run.recordingPath, run.customerId, run.id, audio);
            }
            catch (err) {
                videoError = err instanceof Error ? err.message : String(err);
                this.logger.warn(`session ${run.id}: no video — ${videoError}`);
            }
        }
        else {
            videoError = 'No recording reached the server.';
        }
        await fs_1.promises.rm(run.recordingPath, { force: true }).catch(() => undefined);
        if (audio)
            await fs_1.promises.rm(audio.path, { force: true }).catch(() => undefined);
        try {
            const writeUp = await this.summarize(run);
            const items = writeUp?.requests.slice() ?? [];
            for (const f of run.filed)
                if (!items.some((i) => i.filedId === f.id))
                    items.push({
                        filedId: f.id,
                        type: f.type,
                        summary: f.summary,
                        request: '',
                        ...(0, session_requests_util_1.pieceAroundFiling)(f.t, durationSec),
                    });
            const filed = await this.fileWithPieces({ id: run.id, customerId: run.customerId, scope: run.scope, channel: 'LIVE' }, durationSec, video, items);
            await this.prisma.liveSession.update({
                where: { id: run.id },
                data: {
                    status: video || run.transcript.length ? 'DONE' : 'FAILED',
                    videoKey: video?.key ?? null,
                    videoBytes: video?.bytes ?? null,
                    videoMime: video ? 'video/mp4' : null,
                    summary: writeUp?.summary ||
                        (run.transcript.length ? null : 'Nothing was said in this session.'),
                    error: videoError?.slice(0, 512) ?? null,
                },
            });
            change_feed_1.changeFeed.bump(run.customerId);
            this.logger.log(`session ${run.id} saved: video ${video ? `${Math.round(video.bytes / 1024)} kB` : 'none'}, requests ${filed.join(', ') || 'none'}`);
        }
        finally {
            if (video)
                await fs_1.promises.rm(video.path, { force: true }).catch(() => undefined);
        }
    }
    async callAudio(sessionId, line, recordingPath, recordingStartedAt) {
        if (!line)
            return null;
        try {
            return await line.writeWav(recordingPath.replace(/\.webm$/, '.wav'), recordingStartedAt);
        }
        catch (err) {
            this.logger.warn(`session ${sessionId}: call audio not written — ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
    async makeVideo(recordingPath, customerId, sessionId, audio = null) {
        const out = recordingPath.replace(/\.webm$/, '.mp4');
        try {
            await runFfmpeg((0, live_util_1.ffmpegArgs)(recordingPath, out, audio));
            const { size } = await fs_1.promises.stat(out);
            if (!size)
                throw new Error('ffmpeg wrote an empty video');
            const key = (0, live_util_1.liveVideoKey)(customerId, sessionId);
            await this.storage.putFile(key, out, 'video/mp4');
            return { key, bytes: size, path: out };
        }
        catch (err) {
            await fs_1.promises.rm(out, { force: true }).catch(() => undefined);
            throw err;
        }
    }
    async fileWithPieces(session, durationSec, video, items) {
        const pieces = (0, session_requests_util_1.sessionPieces)(items, durationSec);
        const made = [];
        for (const [i, item] of items.entries()) {
            const piece = pieces[i];
            try {
                if (item.filedId !== null) {
                    const v = await this.prisma.requestVideo.create({
                        data: {
                            featureRequestId: item.filedId,
                            liveSessionId: session.id,
                            customerId: session.customerId,
                            startSec: piece.start,
                            endSec: piece.end,
                        },
                        select: { id: true },
                    });
                    made.push({ videoId: v.id, requestId: item.filedId, piece });
                }
                else {
                    const f = await this.filer.file({
                        scope: session.scope,
                        channel: session.channel,
                        conversationId: null,
                        messageId: null,
                        type: item.type,
                        summary: item.summary,
                        request: item.request.slice(0, feature_requests_store_1.REQUEST_MAX),
                        video: {
                            liveSessionId: session.id,
                            startSec: piece.start,
                            endSec: piece.end,
                        },
                    });
                    if (f.videoId !== null)
                        made.push({ videoId: f.videoId, requestId: f.id, piece });
                }
            }
            catch (err) {
                this.logger.warn(`session ${session.id}: request “${item.summary}” not filed — ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        for (const m of made)
            await this.cutPiece(session, video, m);
        return [...new Set(made.map((m) => m.requestId))];
    }
    async cutPiece(session, video, m) {
        const fail = (error) => this.prisma.requestVideo
            .update({
            where: { id: m.videoId },
            data: { status: 'FAILED', error: error.slice(0, 512) },
        })
            .catch(() => undefined);
        if (!video) {
            await fail('No video was made of this session.');
            return;
        }
        if (m.piece.whole) {
            await this.prisma.requestVideo.update({
                where: { id: m.videoId },
                data: {
                    status: 'DONE',
                    videoKey: video.key,
                    videoBytes: video.bytes,
                    startSec: 0,
                    endSec: m.piece.end || null,
                },
            });
            return;
        }
        const out = video.path.replace(/\.mp4$/, `-r${m.requestId}-${m.videoId}.mp4`);
        try {
            await runFfmpeg((0, session_requests_util_1.pieceArgs)(video.path, out, m.piece.start, m.piece.end));
            const { size } = await fs_1.promises.stat(out);
            if (!size)
                throw new Error('ffmpeg wrote an empty piece');
            const key = (0, session_requests_util_1.pieceVideoKey)(session.customerId, session.id, m.requestId);
            await this.storage.putFile(key, out, 'video/mp4');
            await this.prisma.requestVideo.update({
                where: { id: m.videoId },
                data: { status: 'DONE', videoKey: key, videoBytes: size },
            });
        }
        catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            this.logger.warn(`session ${session.id}: piece ${m.videoId} not cut — ${error}`);
            await fail(error);
        }
        finally {
            await fs_1.promises.rm(out, { force: true }).catch(() => undefined);
        }
    }
    async summarize(run) {
        if (!run.transcript.some((l) => l.who === 'USER'))
            return null;
        const model = this.config.get('OPENAI_ASSISTANT_MODEL')?.trim() || 'gpt-4.1';
        const filed = run.filed.length
            ? `FILED REQUESTS (by the agent during the session)\n${run.filed
                .map((f) => `#${f.id} at [${(0, live_util_1.clock)(f.t)}] · ${f.type} · ${f.summary}`)
                .join('\n')}\n\n`
            : '';
        try {
            const raw = await (0, ai_usage_context_1.withAiUsage)({
                customerId: run.customerId,
                bookId: run.scope.bookId,
                companyId: run.scope.companyId,
                feature: 'LIVE',
            }, () => this.openai.chat({
                model,
                system: session_requests_util_1.SESSION_SUMMARY_SYSTEM,
                user: `${filed}TRANSCRIPT\n${(0, live_util_1.transcriptForSummary)(run.transcript).slice(-60_000)}`,
                jsonSchema: {
                    name: session_requests_util_1.SESSION_SUMMARY_SCHEMA.name,
                    schema: session_requests_util_1.SESSION_SUMMARY_SCHEMA.schema,
                },
                temperature: 0.2,
                timeoutMs: 90_000,
            }));
            return (0, session_requests_util_1.parseWriteUp)(raw, run.filed.map((f) => f.id));
        }
        catch (err) {
            this.logger.warn(`session ${run.id}: no summary — ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
    activeRecording(customerId) {
        for (const rec of this.recordings.values())
            if (rec.customerId === customerId && !rec.ending)
                return rec;
        return undefined;
    }
    async startRecording(customerId, input) {
        for (const run of this.runs.values())
            if (run.customerId === customerId)
                throw new common_1.ConflictException('Stop live assistance first, then record your screen.');
        if (!(await (0, feature_requests_store_1.mayAddRequest)(this.prisma, customerId)))
            throw new common_1.HttpException(`You can send up to ${(0, feature_requests_store_1.requestsPerDay)()} requests a day. Please try again tomorrow.`, common_1.HttpStatus.TOO_MANY_REQUESTS);
        const voice = input.voice === 'PHONE' ? 'PHONE' : 'WEB';
        const line = voice === 'PHONE' ? await this.phoneGuards(customerId) : null;
        const old = this.activeRecording(customerId);
        if (old)
            this.endRecording(old, 'a new recording started');
        const scope = input.bookId
            ? await (0, books_1.ownBook)(this.prisma, customerId, input.bookId)
            : await (0, books_1.ensureDefaultBook)(this.prisma, customerId);
        const row = await this.prisma.liveSession.create({
            data: {
                customerId,
                bookId: scope.bookId,
                companyId: scope.companyId,
                mode: 'RECORD',
                voiceChannel: voice,
                voiceProvider: voice === 'PHONE' ? 'SIGNALWIRE' : 'NONE',
                phoneNumber: line?.to ?? null,
            },
        });
        const rec = {
            id: row.id,
            customerId,
            scope,
            type: (0, feature_requests_store_1.cleanType)(input.type),
            summary: (0, feature_requests_store_1.cleanSummary)(input.summary ?? ''),
            details: (input.details ?? '').trim().slice(0, feature_requests_store_1.REQUEST_MAX),
            startedAt: Date.now(),
            recording: new live_recording_1.LiveRecording(row.id, (0, path_1.join)((0, os_1.tmpdir)(), `cyg-live-${row.id}.webm`)),
            timer: setTimeout(() => this.endRecording(rec, `the ${live_util_1.LIVE_MAX_MINUTES}-minute limit`), live_util_1.LIVE_MAX_MINUTES * 60_000),
            ending: false,
            voice,
            callSid: null,
            phone: null,
        };
        this.recordings.set(row.id, rec);
        if (line) {
            try {
                rec.callSid = await this.dial(row.id, scope, line, (token) => (0, live_util_1.recordingCallLaml)(this.voice.liveStreamUrl(), token, input.lang));
            }
            catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                this.logger.warn(`recording ${row.id}: call not placed — ${message}`);
                clearTimeout(rec.timer);
                this.recordings.delete(row.id);
                await this.prisma.liveSession.update({
                    where: { id: row.id },
                    data: {
                        status: 'FAILED',
                        endedAt: new Date(),
                        error: message.slice(0, 512),
                    },
                });
                throw new common_1.BadGatewayException('We could not call your phone. Try again.');
            }
        }
        this.logger.log(`recording ${row.id} started for customer ${customerId}${line ? ` by phone (${rec.callSid})` : ''}`);
        return { sessionId: row.id, maxMinutes: live_util_1.LIVE_MAX_MINUTES };
    }
    endRecording(rec, reason) {
        if (rec.ending)
            return;
        rec.ending = true;
        clearTimeout(rec.timer);
        if (rec.voice === 'PHONE')
            this.endCall(rec.callSid, rec.phone);
        this.broadcast(rec.customerId, {
            type: 'ended',
            sessionId: rec.id,
            reason,
        });
        this.logger.log(`recording ${rec.id} ended (${reason}), ${Math.round((Date.now() - rec.startedAt) / 1000)}s`);
        void this.finishRecording(rec)
            .catch((err) => this.logger.error(`recording ${rec.id} not finished: ${err instanceof Error ? err.message : String(err)}`))
            .finally(() => this.recordings.delete(rec.id));
    }
    async finishRecording(rec) {
        const durationSec = Math.round((Date.now() - rec.startedAt) / 1000);
        await this.prisma.liveSession.update({
            where: { id: rec.id },
            data: { status: 'PROCESSING', endedAt: new Date(), durationSec },
        });
        change_feed_1.changeFeed.bump(rec.customerId);
        await rec.recording.waitForEnd();
        const path = rec.recording.path;
        let video = null;
        let error = null;
        let lines = [];
        const audio = await this.callAudio(rec.id, rec.phone, path, rec.recording.startedAt);
        try {
            if (rec.recording.hasData) {
                try {
                    video = await this.makeVideo(path, rec.customerId, rec.id, audio);
                }
                catch (err) {
                    error = err instanceof Error ? err.message : String(err);
                    this.logger.warn(`recording ${rec.id}: no video — ${error}`);
                }
                lines = !audio
                    ? rec.voice === 'PHONE'
                        ? []
                        : await this.transcribeRecording(rec, path)
                    : video
                        ? await this.transcribeRecording(rec, video.path)
                        : await this.transcribeRecording(rec, audio.path, audio.offsetSec);
            }
            else {
                error = 'No recording reached the server.';
            }
            await fs_1.promises.rm(path, { force: true }).catch(() => undefined);
            if (audio)
                await fs_1.promises.rm(audio.path, { force: true }).catch(() => undefined);
            const writeUp = await this.recordingWriteUp(rec, lines);
            let items = writeUp?.requests ?? [];
            if (!items.length)
                items = [
                    {
                        filedId: null,
                        type: rec.type,
                        summary: rec.summary || 'Screen recording',
                        request: (0, live_util_1.recordingRequestText)(rec.details, feature_requests_store_1.REQUEST_MAX),
                        startSec: 0,
                        endSec: durationSec,
                    },
                ];
            else if (items.length === 1)
                items = [
                    {
                        ...items[0],
                        type: rec.type,
                        summary: rec.summary || items[0].summary || 'Screen recording',
                    },
                ];
            const filed = await this.fileWithPieces({ id: rec.id, customerId: rec.customerId, scope: rec.scope, channel: 'RECORD' }, durationSec, video, items);
            await this.prisma.liveSession.update({
                where: { id: rec.id },
                data: {
                    status: video ? 'DONE' : 'FAILED',
                    videoKey: video?.key ?? null,
                    videoBytes: video?.bytes ?? null,
                    videoMime: video ? 'video/mp4' : null,
                    transcript: lines.length ? (0, live_util_1.transcriptText)(lines) : null,
                    error: error?.slice(0, 512) ?? null,
                },
            });
            change_feed_1.changeFeed.bump(rec.customerId);
            this.logger.log(`recording ${rec.id} saved: video ${video ? `${Math.round(video.bytes / 1024)} kB` : 'none'}, ${lines.length} lines said, requests ${filed.join(', ') || 'none'}`);
        }
        finally {
            if (video)
                await fs_1.promises.rm(video.path, { force: true }).catch(() => undefined);
        }
    }
    async transcribeRecording(rec, path, shiftSec = 0) {
        const out = path.replace(/\.\w+$/, '-voice.m4a');
        const shift = (lines) => shiftSec
            ? lines.map((l) => ({
                ...l,
                t: Math.max(0, Math.round(l.t + shiftSec)),
            }))
            : lines;
        try {
            await runFfmpeg((0, live_util_1.audioArgs)(path, out));
            const { size } = await fs_1.promises.stat(out);
            if (!size || size > live_util_1.TRANSCRIBE_MAX_BYTES)
                return [];
            const audio = await fs_1.promises.readFile(out);
            return await (0, ai_usage_context_1.withAiUsage)({
                customerId: rec.customerId,
                bookId: rec.scope.bookId,
                companyId: rec.scope.companyId,
                feature: 'REQUESTS',
            }, async () => {
                try {
                    const timed = await this.openai.transcribeTimed(audio, 'recording.m4a', 'audio/mp4');
                    const lines = (0, session_requests_util_1.timedLines)(timed.segments);
                    if (lines.length)
                        return shift(lines);
                    if (timed.text)
                        return [{ t: 0, who: 'USER', text: timed.text }];
                }
                catch (err) {
                    this.logger.warn(`recording ${rec.id}: no timed transcript — ${err instanceof Error ? err.message : String(err)}`);
                }
                const text = (await this.openai.transcribe(audio, 'recording.m4a', 'audio/mp4')).trim();
                return text ? [{ t: 0, who: 'USER', text }] : [];
            });
        }
        catch (err) {
            this.logger.warn(`recording ${rec.id}: not transcribed — ${err instanceof Error ? err.message : String(err)}`);
            return [];
        }
        finally {
            await fs_1.promises.rm(out, { force: true }).catch(() => undefined);
        }
    }
    async recordingWriteUp(rec, lines) {
        if (!lines.length)
            return null;
        const model = this.config.get('OPENAI_ASSISTANT_MODEL')?.trim() || 'gpt-4.1';
        try {
            const raw = await (0, ai_usage_context_1.withAiUsage)({
                customerId: rec.customerId,
                bookId: rec.scope.bookId,
                companyId: rec.scope.companyId,
                feature: 'REQUESTS',
            }, () => this.openai.chat({
                model,
                system: session_requests_util_1.RECORDING_REQUESTS_SYSTEM,
                user: [
                    `They chose: ${rec.type === 'BUG' ? 'report a bug' : 'suggest a feature'}.`,
                    rec.summary ? `TITLE THEY TYPED\n${rec.summary}` : '',
                    rec.details ? `DETAILS THEY TYPED\n${rec.details}` : '',
                    `WHAT THEY SAID\n${(0, live_util_1.transcriptForSummary)(lines).slice(0, 40_000)}`,
                ]
                    .filter(Boolean)
                    .join('\n\n'),
                jsonSchema: {
                    name: session_requests_util_1.RECORDING_REQUESTS_SCHEMA.name,
                    schema: session_requests_util_1.RECORDING_REQUESTS_SCHEMA.schema,
                },
                temperature: 0.2,
                timeoutMs: 90_000,
            }));
            return (0, session_requests_util_1.parseWriteUp)(raw);
        }
        catch (err) {
            this.logger.warn(`recording ${rec.id}: not written up — ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
};
exports.LiveService = LiveService;
exports.LiveService = LiveService = LiveService_1 = __decorate([
    (0, common_1.Injectable)(),
    __param(10, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        config_1.ConfigService,
        assistant_service_1.AssistantService,
        openai_client_1.OpenAiClient,
        object_storage_service_1.ObjectStorageService,
        ai_usage_service_1.AiUsageService,
        voice_calls_service_1.VoiceCallsService,
        request_filer_service_1.RequestFilerService,
        signalwire_client_1.SignalWireClient,
        jwt_1.JwtService,
        comm_usage_service_1.CommUsageService])
], LiveService);
function runFfmpeg(args) {
    const bin = ffmpeg_static_1.default;
    if (!bin)
        return Promise.reject(new Error('ffmpeg is not installed'));
    return new Promise((resolve, reject) => {
        const child = (0, child_process_1.spawn)(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        child.stderr.on('data', (d) => {
            err = (err + d.toString()).slice(-2000);
        });
        const timer = setTimeout(() => child.kill('SIGKILL'), 20 * 60_000);
        child.on('error', (e) => {
            clearTimeout(timer);
            reject(e);
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0)
                resolve();
            else
                reject(new Error(`ffmpeg exited ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`));
        });
    });
}
//# sourceMappingURL=live.service.js.map