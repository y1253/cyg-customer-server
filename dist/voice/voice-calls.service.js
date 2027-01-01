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
var VoiceCallsService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.VoiceCallsService = void 0;
exports.toCallView = toCallView;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const jwt_1 = require("@nestjs/jwt");
const comm_usage_service_1 = require("../comm-usage/comm-usage.service");
const rxjs_1 = require("rxjs");
const assistant_tools_1 = require("../assistant/assistant-tools");
const assistant_service_1 = require("../assistant/assistant.service");
const customer_outbox_service_1 = require("../assistant/customer-outbox.service");
const books_1 = require("../bookkeeping/books");
const scope_1 = require("../bookkeeping/scope");
const signalwire_client_1 = require("../messaging/signalwire.client");
const messaging_util_1 = require("../messaging/messaging.util");
const subscription_service_1 = require("../billing/subscription.service");
const prisma_service_1 = require("../prisma/prisma.service");
const object_storage_service_1 = require("../storage/object-storage.service");
const voice_util_1 = require("./voice.util");
const DEFAULT_AI_CALLS_PER_DAY = 5;
const RING_SECONDS = 30;
let VoiceCallsService = VoiceCallsService_1 = class VoiceCallsService {
    prisma;
    config;
    signalwire;
    storage;
    tools;
    outbox;
    usage;
    chats;
    subscriptions;
    logger = new common_1.Logger(VoiceCallsService_1.name);
    jwt;
    outboundMissed$ = new rxjs_1.Subject();
    otherCallStatus$ = new rxjs_1.Subject();
    personCalls = new Map();
    constructor(prisma, config, signalwire, storage, tools, outbox, usage, chats, subscriptions) {
        this.prisma = prisma;
        this.config = config;
        this.signalwire = signalwire;
        this.storage = storage;
        this.tools = tools;
        this.outbox = outbox;
        this.usage = usage;
        this.chats = chats;
        this.subscriptions = subscriptions;
        this.jwt = new jwt_1.JwtService({
            secret: config.getOrThrow('CUSTOMER_JWT_SECRET'),
        });
    }
    onModuleInit() {
        this.tools?.setCallHandler((ctx, about) => this.callMeNow(ctx, about));
        this.tools?.setPersonCallHandler((ctx, person, message) => this.callPersonNow(ctx, person, message));
    }
    async callMeNow(ctx, about) {
        const c = ctx.conversation;
        const chat = c && (c.statementId || c.attachmentId) ? c.id : null;
        return this.callMe(ctx.scope, about, chat);
    }
    async callMeFromChat(scope, target) {
        if (!this.chats)
            return { ok: false, error: 'Phone calls are not set up.' };
        const conversation = await this.chats.threadFor(scope, target);
        const placed = await this.callMe(scope, conversation.title ?? 'this', conversation.id);
        await this.chats.save(conversation, 'ASSISTANT', placed.ok
            ? `${placed.summary} — pick up and we'll go through it together. What we say is added here after the call.`
            : `I could not call you: ${placed.error}`);
        return placed;
    }
    async callMeFromWebsite(scope) {
        return this.callMe(scope, 'nothing in particular yet — they pressed "Call me" on the website. Greet them and ask how you can help', null);
    }
    async callMeAvailable(customerId) {
        return (await this.callMeState(customerId)).available;
    }
    async callMeState(customerId) {
        const [customer, voice] = await Promise.all([
            this.prisma.customer.findFirst({
                where: { id: customerId, deletedAt: null },
                select: { phoneE164: true },
            }),
            this.canCall(),
        ]);
        const hasPhone = !!customer?.phoneE164;
        return { available: voice && hasPhone, voice, hasPhone };
    }
    async callMe(scope, about, chat) {
        const customer = await this.prisma.customer.findFirst({
            where: { id: scope.customerId, deletedAt: null },
            select: { phoneE164: true },
        });
        if (!customer?.phoneE164) {
            return {
                ok: false,
                error: 'There is no phone number on the account — they can add one on the Account page.',
            };
        }
        if (!(await this.canCall()))
            return { ok: false, error: 'Phone calls are not set up right now.' };
        const planNo = await this.planRefusal(scope.customerId);
        if (planNo)
            return { ok: false, error: planNo };
        if (await this.overCallLimit(scope.customerId)) {
            return {
                ok: false,
                error: "Today's limit of calls from the assistant is reached — try again tomorrow.",
            };
        }
        const peer = customer.phoneE164;
        setTimeout(() => {
            void this.callCustomer({
                scope,
                peer,
                purpose: 'REQUESTED',
                script: `They asked you to call them about: ${about}. Start with that.`,
                about: chat,
            }).then((r) => {
                if ('error' in r)
                    this.logger.warn(`call_me for customer ${scope.customerId} not placed: ${r.error}`);
            });
        }, 4000);
        return {
            ok: true,
            summary: `Calling the customer at the number ending ${peer.slice(-4)}`,
        };
    }
    async callPersonNow(ctx, person, message) {
        if (!(await this.canCall()))
            return { ok: false, error: 'Phone calls are not set up right now.' };
        const planNo = await this.planRefusal(ctx.scope.customerId);
        if (planNo)
            return { ok: false, error: planNo };
        if (await this.overCallLimit(ctx.scope.customerId)) {
            return {
                ok: false,
                error: "Today's limit of calls from the assistant is reached — try again tomorrow.",
            };
        }
        const scope = ctx.scope;
        const origin = ctx.conversation?.id ?? null;
        const label = person.name ?? person.phone;
        setTimeout(() => {
            void this.callCustomer({
                scope,
                peer: person.phone,
                purpose: 'THIRD_PARTY',
                script: message,
                contactId: person.contactId,
                contactName: person.name,
            }).then((r) => {
                if ('error' in r) {
                    this.logger.warn(`call_person for customer ${scope.customerId} not placed: ${r.error}`);
                    if (origin)
                        void this.reportToCustomer(origin, `I couldn't call ${label}: ${r.error}`);
                }
                else if (origin) {
                    this.personCalls.set(r.callSid, {
                        originConversationId: origin,
                        name: person.name,
                        phone: person.phone,
                    });
                }
            });
        }, 4000);
        return { ok: true, summary: `Calling ${label} (${person.phone})` };
    }
    notePersonOutcome(callSid, outcome) {
        const pending = this.personCalls.get(callSid);
        if (pending)
            pending.outcome = outcome;
    }
    async reportPersonCall(call) {
        const pending = this.personCalls.get(call.callSid);
        if (!pending)
            return;
        this.personCalls.delete(call.callSid);
        const label = pending.name
            ? `${pending.name} (${pending.phone})`
            : pending.phone;
        let text;
        const ended = pending.outcome;
        if (!call.answeredAt) {
            text = `I called ${label} but nobody answered, so your message was not delivered. Want me to text them instead, or try again later?`;
        }
        else if (ended?.outcome === 'VOICEMAIL') {
            text = `I called ${label} and got their voicemail, so I left your message there.`;
        }
        else if (ended?.outcome === 'WRONG_NUMBER') {
            text = `I called ${label}, but they said it is the wrong number. Your message was not delivered.`;
        }
        else if (ended) {
            const verb = ended.outcome === 'DECLINED'
                ? 'tried to give them your message, but they did not want it'
                : 'gave them your message';
            text = `I called ${label} and ${verb}.${ended.reply ? ` They said: "${ended.reply}"` : ''}`;
        }
        else {
            const said = await this.prisma.aiMessage.findMany({
                where: {
                    conversationId: call.conversationId,
                    role: 'USER',
                    createdAt: { gte: call.startedAt },
                },
                orderBy: { id: 'asc' },
                select: { text: true },
            });
            const words = said
                .map((m) => m.text.trim())
                .filter((t) => t && !(0, voice_util_1.isVoicemailPrompt)(t))
                .join(' ')
                .slice(0, 600);
            text = `I called ${label} and gave them your message.${words ? ` They said: "${words}"` : ''}`;
        }
        await this.reportToCustomer(pending.originConversationId, text);
    }
    async reportToCustomer(conversationId, text) {
        try {
            const origin = await this.prisma.aiConversation.findUnique({
                where: { id: conversationId },
            });
            if (!origin)
                return;
            const scope = (0, scope_1.scopeOf)(origin);
            const channel = origin.channel === 'SMS' ||
                origin.channel === 'WHATSAPP' ||
                origin.channel === 'EMAIL'
                ? origin.channel
                : origin.channel === 'VOICE'
                    ? 'SMS'
                    : null;
            if (channel && this.outbox) {
                const sent = await this.outbox.send(scope, channel, text);
                if (sent.ok)
                    return;
            }
            await this.prisma.aiMessage.create({
                data: {
                    conversationId: origin.id,
                    customerId: origin.customerId,
                    bookId: origin.bookId,
                    companyId: origin.companyId,
                    channel: origin.channel,
                    role: 'ASSISTANT',
                    text,
                },
            });
            await this.prisma.aiConversation.update({
                where: { id: origin.id },
                data: { lastMessageAt: new Date() },
            });
        }
        catch (err) {
            this.logger.warn(`call_person report not delivered: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    async planRefusal(customerId) {
        if (!this.subscriptions)
            return null;
        try {
            const state = await this.subscriptions.state(customerId);
            if (!state.active)
                return 'Their CYG Finance plan is not active, so no AI call can be placed — they can subscribe at cygfinance.com.';
            if (state.cost?.reached)
                return "All of this month's plan is used up, so no AI call can be placed until it resets on the 1st.";
            const left = await this.subscriptions.callMinutesLeft(customerId);
            if (left !== null && left <= 0)
                return "Their free trial's call minutes are used up — they can subscribe at cygfinance.com to keep using calls.";
            return null;
        }
        catch {
            return null;
        }
    }
    async overCallLimit(customerId) {
        const max = Number(this.config.get('AI_CALLS_PER_DAY'));
        const limit = Number.isFinite(max) && max >= 0 ? max : DEFAULT_AI_CALLS_PER_DAY;
        const since = new Date();
        since.setUTCHours(0, 0, 0, 0);
        const count = await this.prisma.aiCall.count({
            where: {
                customerId,
                direction: 'OUTBOUND',
                purpose: { in: ['REQUESTED', 'AI_SCHEDULE', 'THIRD_PARTY'] },
                startedAt: { gte: since },
            },
        });
        return count >= limit;
    }
    async settings() {
        const row = await this.prisma.customerVoiceSettings
            .findUnique({ where: { singleton: 'GLOBAL' } })
            .catch(() => null);
        return {
            enabled: row?.enabled ?? false,
            voice: (0, voice_util_1.isVoice)(row?.voice) ? row.voice : voice_util_1.DEFAULT_VOICE,
            greeting: row?.greeting?.trim() || null,
            maxMinutes: Math.min(Math.max(row?.maxMinutes ?? 15, 1), 60),
            language: (0, voice_util_1.isLanguage)(row?.language) ? row.language : voice_util_1.DEFAULT_LANGUAGE,
        };
    }
    async canCall() {
        return ((await this.settings()).enabled &&
            this.signalwire.configured &&
            !!this.config.get('OPENAI_API_KEY')?.trim());
    }
    base() {
        return (this.config.get('PUBLIC_BASE_URL')?.trim().replace(/\/+$/, '') ||
            'https://cygfinance.com');
    }
    streamUrl() {
        return (this.config.get('VOICE_STREAM_URL')?.trim() ||
            `${this.base().replace(/^http/, 'ws')}/api/voice/stream`);
    }
    liveStreamUrl() {
        const voice = this.config.get('VOICE_STREAM_URL')?.trim();
        return voice
            ? voice.replace(/\/api\/voice\/stream\/?$/, '/api/live/phone')
            : `${this.base().replace(/^http/, 'ws')}/api/live/phone`;
    }
    async fromNumber() {
        const row = await this.prisma.intakeNumber.findFirst({
            where: { releasedAt: null },
            orderBy: { createdAt: 'asc' },
            select: { phoneNumber: true },
        });
        return row?.phoneNumber ?? null;
    }
    statusUrl() {
        return `${this.base()}/api/voice/status`;
    }
    sign(claims, ttlSeconds = 300) {
        return this.jwt.sign({ ...claims, typ: voice_util_1.VOICE_TOKEN_TYPE }, { expiresIn: ttlSeconds });
    }
    verify(token) {
        if (!token)
            return null;
        try {
            const c = this.jwt.verify(token);
            if (c.typ !== voice_util_1.VOICE_TOKEN_TYPE || !(0, messaging_util_1.asE164)(c.peer))
                return null;
            if (c.purpose === 'PROSPECT' || c.purpose === 'COMPANY_SUPPORT') {
                return c.dir === 'INBOUND' ? { ...c, sub: 0 } : null;
            }
            return typeof c.sub === 'number' ? c : null;
        }
        catch {
            return null;
        }
    }
    async conversationFor(claims) {
        const found = await this.prisma.aiConversation.findFirst({
            where: {
                customerId: claims.sub,
                channel: 'VOICE',
                peer: claims.peer,
                attachmentId: null,
            },
            orderBy: { id: 'desc' },
        });
        const pinned = claims.dir === 'OUTBOUND' &&
            (claims.bookId !== undefined || claims.companyId !== undefined)
            ? await (0, books_1.legacyBook)(this.prisma, claims.sub, claims)
            : null;
        const book = pinned
            ? {
                bookId: pinned.bookId,
                companyId: pinned.companyId,
                bookChosen: true,
                awaitingBook: false,
            }
            : null;
        if (found) {
            return book
                ? this.prisma.aiConversation.update({
                    where: { id: found.id },
                    data: book,
                })
                : found;
        }
        const sms = book
            ? null
            : await this.prisma.aiConversation.findFirst({
                where: {
                    customerId: claims.sub,
                    channel: { in: ['SMS', 'WHATSAPP'] },
                    peer: claims.peer,
                    bookChosen: true,
                },
                orderBy: { lastMessageAt: 'desc' },
            });
        const fallback = book || sms ? null : await (0, books_1.ensureDefaultBook)(this.prisma, claims.sub);
        return this.prisma.aiConversation.create({
            data: {
                customerId: claims.sub,
                channel: 'VOICE',
                peer: claims.peer,
                title: claims.purpose === 'THIRD_PARTY'
                    ? `Calls with ${claims.contactName ?? claims.peer}`
                    : 'Phone calls',
                bookId: (book ?? sms ?? fallback).bookId,
                companyId: (book ?? sms ?? fallback).companyId,
                bookChosen: book?.bookChosen ?? !!sms,
            },
        });
    }
    async started(claims, conversation, callSid) {
        const existing = await this.prisma.aiCall.findUnique({
            where: { callSid },
        });
        if (existing) {
            return this.prisma.aiCall.update({
                where: { id: existing.id },
                data: {
                    status: 'IN_PROGRESS',
                    answeredAt: existing.answeredAt ?? new Date(),
                    conversationId: conversation.id,
                },
            });
        }
        const call = await this.prisma.aiCall.create({
            data: {
                customerId: claims.sub,
                bookId: conversation.bookId,
                companyId: conversation.companyId,
                conversationId: conversation.id,
                callSid,
                direction: claims.dir,
                peer: claims.peer,
                fromNumber: claims.to ?? null,
                purpose: claims.purpose ?? 'INBOUND',
                contactId: claims.contactId ?? null,
                scheduleRunId: claims.runId ?? null,
                status: 'IN_PROGRESS',
                answeredAt: new Date(),
            },
        });
        this.recordStart(call);
        return call;
    }
    recordStart(call) {
        const inbound = call.direction === 'INBOUND';
        this.usage?.callStarted({
            customerId: call.customerId,
            bookId: call.bookId,
            companyId: call.companyId,
            aiCallId: call.id,
            callSid: call.callSid,
            direction: inbound ? 'IN' : 'OUT',
            purpose: call.purpose,
            from: inbound ? call.peer : call.fromNumber,
            to: inbound ? call.fromNumber : call.peer,
        });
    }
    prospectStarted(callSid, claims) {
        this.usage?.callStarted({
            customerId: null,
            callSid,
            direction: 'IN',
            purpose: claims.purpose ?? 'PROSPECT',
            from: claims.peer,
            to: claims.to ?? null,
        });
    }
    prospectEnded(callSid, durationSec) {
        this.usage?.callEnded(callSid, { durationSec, recorded: false });
    }
    async ended(callSid, extra) {
        const call = await this.prisma.aiCall.findUnique({ where: { callSid } });
        if (!call)
            return;
        let recordingKey = null;
        if (extra.wav && !extra.recordingSid && this.storage.configured) {
            recordingKey = `voice/${call.customerId}/${call.callSid}.wav`;
            await this.storage
                .putBuffer(recordingKey, extra.wav, 'audio/wav')
                .catch((err) => {
                recordingKey = null;
                this.logger.warn(`call ${callSid}: recording not stored: ${err instanceof Error ? err.message : String(err)}`);
            });
        }
        const end = new Date();
        const from = call.answeredAt ?? call.startedAt;
        const durationSec = Math.max(0, Math.round((end.getTime() - from.getTime()) / 1000));
        this.usage?.callEnded(callSid, {
            durationSec,
            recorded: call.direction === 'OUTBOUND' ||
                !!(extra.recordingSid ?? call.recordingSid),
        });
        await this.prisma.aiCall.update({
            where: { id: call.id },
            data: {
                status: call.status === 'IN_PROGRESS' ? 'COMPLETED' : call.status,
                endedAt: end,
                durationSec,
                ...(extra.recordingSid ? { recordingSid: extra.recordingSid } : {}),
                ...(recordingKey ? { recordingKey } : {}),
                ...(extra.error ? { error: extra.error.slice(0, 512) } : {}),
            },
        });
        if (call.purpose === 'THIRD_PARTY') {
            const fresh = await this.prisma.aiCall.findUnique({
                where: { id: call.id },
            });
            if (fresh)
                await this.reportPersonCall(fresh);
        }
    }
    async callCustomer(input) {
        const to = (0, messaging_util_1.asE164)(input.peer);
        if (!to)
            return { error: 'No phone number to call.' };
        if (!(await this.canCall()))
            return { error: 'Phone calls are not set up.' };
        const planNo = await this.planRefusal(input.scope.customerId);
        if (planNo)
            return { error: planNo };
        const fromNumber = await this.fromNumber();
        if (!fromNumber)
            return { error: 'No receipt number to call from.' };
        const from = { phoneNumber: fromNumber };
        const claims = {
            sub: input.scope.customerId,
            peer: to,
            to: from.phoneNumber,
            dir: 'OUTBOUND',
            purpose: input.purpose,
            bookId: input.scope.bookId,
            runId: input.runId ?? null,
            script: input.script.slice(0, 1500),
            ...(input.about ? { about: input.about } : {}),
            ...(input.purpose === 'THIRD_PARTY'
                ? {
                    contactId: input.contactId ?? null,
                    contactName: input.contactName ?? null,
                }
                : {}),
        };
        try {
            const callSid = await this.signalwire.createCall({
                to,
                from: from.phoneNumber,
                laml: (0, voice_util_1.connectStreamLaml)(this.streamUrl(), {
                    token: this.sign(claims, 600),
                }),
                statusCallback: this.statusUrl(),
                record: true,
                timeoutSec: RING_SECONDS,
            });
            const conversation = await this.conversationFor({
                ...claims,
                typ: voice_util_1.VOICE_TOKEN_TYPE,
            });
            const call = await this.prisma.aiCall.create({
                data: {
                    customerId: input.scope.customerId,
                    bookId: input.scope.bookId,
                    companyId: input.scope.companyId,
                    conversationId: conversation.id,
                    callSid,
                    direction: 'OUTBOUND',
                    peer: to,
                    fromNumber: from.phoneNumber,
                    purpose: input.purpose,
                    contactId: input.contactId ?? null,
                    scheduleRunId: input.runId ?? null,
                    aiScheduleRunId: input.aiScheduleRunId ?? null,
                    status: 'RINGING',
                },
            });
            this.recordStart(call);
            return { callSid };
        }
        catch (err) {
            return { error: err instanceof Error ? err.message : String(err) };
        }
    }
    async onStatus(callSid, rawStatus, durationSec) {
        const call = await this.prisma.aiCall.findUnique({ where: { callSid } });
        if (!call) {
            this.otherCallStatus$.next({
                callSid,
                status: (0, voice_util_1.callStatusOf)(rawStatus),
                durationSec,
            });
            return;
        }
        const status = (0, voice_util_1.callStatusOf)(rawStatus);
        const terminal = status === 'COMPLETED' || status === 'NO_ANSWER' || status === 'FAILED';
        if (terminal && durationSec !== null) {
            this.usage?.callEnded(callSid, {
                durationSec,
                recorded: call.direction === 'OUTBOUND' || !!call.recordingSid,
            });
        }
        const next = call.answeredAt && terminal ? 'COMPLETED' : status;
        await this.prisma.aiCall.update({
            where: { id: call.id },
            data: {
                status: next,
                ...(terminal && !call.endedAt ? { endedAt: new Date() } : {}),
                ...(terminal && durationSec !== null && !call.durationSec
                    ? { durationSec }
                    : {}),
            },
        });
        if (terminal && !call.answeredAt && call.purpose === 'THIRD_PARTY') {
            await this.reportPersonCall(call);
        }
        if (terminal &&
            !call.answeredAt &&
            (status === 'NO_ANSWER' || status === 'FAILED') &&
            (call.scheduleRunId ||
                call.aiScheduleRunId ||
                call.purpose === 'REQUEST_UPDATE')) {
            this.outboundMissed$.next({
                runId: call.scheduleRunId,
                aiRunId: call.aiScheduleRunId,
                callSid: call.callSid,
                purpose: call.purpose,
                status: rawStatus,
            });
        }
    }
    async callsFor(scope, before, take) {
        const rows = await this.prisma.aiCall.findMany({
            where: {
                ...(0, scope_1.scopeWhere)(scope),
                ...(before ? { startedAt: { lt: before } } : {}),
            },
            orderBy: { startedAt: 'desc' },
            take,
            include: {
                contact: { select: { name: true } },
                customer: { select: { name: true } },
            },
        });
        return rows.map(toCallView);
    }
    async recording(scope, id) {
        const call = await this.prisma.aiCall.findFirst({
            where: { id, ...(0, scope_1.scopeWhere)(scope) },
        });
        if (!call)
            throw new common_1.NotFoundException('Call not found');
        let sid = call.recordingSid;
        if (!sid && !call.recordingKey) {
            const list = await this.signalwire.listRecordings(call.callSid);
            sid = list.find((r) => r.status !== 'absent')?.sid ?? null;
            if (sid) {
                await this.prisma.aiCall.update({
                    where: { id: call.id },
                    data: { recordingSid: sid },
                });
            }
        }
        if (sid) {
            return {
                body: await this.signalwire.fetchRecording(sid),
                contentType: 'audio/mpeg',
                filename: `call-${call.id}.mp3`,
            };
        }
        if (call.recordingKey) {
            return {
                body: await this.storage.getBuffer(call.recordingKey),
                contentType: 'audio/wav',
                filename: `call-${call.id}.wav`,
            };
        }
        throw new common_1.NotFoundException('This call has no recording');
    }
    async transcript(scope, id) {
        const call = await this.prisma.aiCall.findFirst({
            where: { id, ...(0, scope_1.scopeWhere)(scope) },
            select: { conversationId: true, startedAt: true, endedAt: true },
        });
        if (!call)
            throw new common_1.NotFoundException('Call not found');
        const next = await this.prisma.aiCall.findFirst({
            where: {
                conversationId: call.conversationId,
                startedAt: { gt: call.startedAt },
            },
            orderBy: { startedAt: 'asc' },
            select: { startedAt: true },
        });
        const w = (0, voice_util_1.callWindow)(call, next?.startedAt ?? null);
        const rows = await this.prisma.aiMessage.findMany({
            where: {
                conversationId: call.conversationId,
                channel: 'VOICE',
                createdAt: { gte: w.from, lt: w.to },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: 500,
            select: { id: true, role: true, text: true, createdAt: true },
        });
        return {
            lines: rows.map((m) => ({
                id: m.id,
                role: m.role,
                text: m.text,
                at: m.createdAt.toISOString(),
            })),
        };
    }
};
exports.VoiceCallsService = VoiceCallsService;
exports.VoiceCallsService = VoiceCallsService = VoiceCallsService_1 = __decorate([
    (0, common_1.Injectable)(),
    __param(4, (0, common_1.Optional)()),
    __param(5, (0, common_1.Optional)()),
    __param(6, (0, common_1.Optional)()),
    __param(7, (0, common_1.Optional)()),
    __param(8, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        config_1.ConfigService,
        signalwire_client_1.SignalWireClient,
        object_storage_service_1.ObjectStorageService,
        assistant_tools_1.AssistantTools,
        customer_outbox_service_1.CustomerOutbox,
        comm_usage_service_1.CommUsageService,
        assistant_service_1.AssistantService,
        subscription_service_1.SubscriptionService])
], VoiceCallsService);
function toCallView(c) {
    const inbound = c.direction === 'INBOUND';
    const thirdParty = c.purpose === 'THIRD_PARTY';
    const contactName = thirdParty ? (c.contact?.name ?? null) : null;
    return {
        id: c.id,
        direction: c.direction,
        purpose: c.purpose,
        status: c.status,
        startedAt: c.startedAt.toISOString(),
        answeredAt: c.answeredAt?.toISOString() ?? null,
        endedAt: c.endedAt?.toISOString() ?? null,
        fromNumber: inbound ? c.peer : c.fromNumber,
        toNumber: inbound ? c.fromNumber : c.peer,
        withName: thirdParty
            ? (contactName ?? c.peer)
            : c.customer?.name?.trim() || 'you',
        contactName,
        durationSec: c.durationSec,
        hasRecording: !!c.recordingSid ||
            !!c.recordingKey ||
            (c.status === 'COMPLETED' && !!c.answeredAt),
    };
}
//# sourceMappingURL=voice-calls.service.js.map