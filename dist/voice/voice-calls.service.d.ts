import { OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AiCall, AiConversation } from '@prisma/client';
import { CommUsageService } from '../comm-usage/comm-usage.service';
import { Subject } from 'rxjs';
import { AssistantTools, type PersonTarget, type ToolContext } from '../assistant/assistant-tools';
import { AssistantService } from '../assistant/assistant.service';
import { CustomerOutbox } from '../assistant/customer-outbox.service';
import { type BookScope } from '../bookkeeping/scope';
import { SignalWireClient } from '../messaging/signalwire.client';
import { SubscriptionService } from '../billing/subscription.service';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { callStatusOf, type CallPurpose, type PersonCallOutcome, type VoiceTokenClaims } from './voice.util';
export interface VoiceSettings {
    enabled: boolean;
    voice: string;
    greeting: string | null;
    maxMinutes: number;
    language: string;
}
export interface OutboundMissed {
    runId: number | null;
    aiRunId: number | null;
    callSid: string;
    purpose: string;
    status: string;
}
export interface CallView {
    id: number;
    direction: string;
    purpose: string;
    status: string;
    startedAt: string;
    answeredAt: string | null;
    endedAt: string | null;
    durationSec: number | null;
    hasRecording: boolean;
    fromNumber: string | null;
    toNumber: string | null;
    withName: string;
    contactName: string | null;
    hasTranscript?: boolean;
}
export interface TranscriptLine {
    id: number;
    role: string;
    text: string;
    at: string;
}
export declare class VoiceCallsService implements OnModuleInit {
    private readonly prisma;
    private readonly config;
    private readonly signalwire;
    private readonly storage;
    private readonly tools?;
    private readonly outbox?;
    private readonly usage?;
    private readonly chats?;
    private readonly subscriptions?;
    private readonly logger;
    private readonly jwt;
    readonly outboundMissed$: Subject<OutboundMissed>;
    readonly otherCallStatus$: Subject<{
        callSid: string;
        status: ReturnType<typeof callStatusOf>;
        durationSec: number | null;
    }>;
    private readonly personCalls;
    constructor(prisma: PrismaService, config: ConfigService, signalwire: SignalWireClient, storage: ObjectStorageService, tools?: AssistantTools | undefined, outbox?: CustomerOutbox | undefined, usage?: CommUsageService | undefined, chats?: AssistantService | undefined, subscriptions?: SubscriptionService | undefined);
    onModuleInit(): void;
    callMeNow(ctx: ToolContext, about: string): Promise<{
        ok: true;
        summary: string;
    } | {
        ok: false;
        error: string;
    }>;
    callMeFromChat(scope: BookScope, target: {
        statementId?: number;
        attachmentId?: number;
    }): Promise<{
        ok: true;
        summary: string;
    } | {
        ok: false;
        error: string;
    }>;
    callMeFromWebsite(scope: BookScope): Promise<{
        ok: true;
        summary: string;
    } | {
        ok: false;
        error: string;
    }>;
    callMeAvailable(customerId: number): Promise<boolean>;
    callMeState(customerId: number): Promise<{
        available: boolean;
        voice: boolean;
        hasPhone: boolean;
    }>;
    private callMe;
    callPersonNow(ctx: ToolContext, person: PersonTarget, message: string): Promise<{
        ok: true;
        summary: string;
    } | {
        ok: false;
        error: string;
    }>;
    notePersonOutcome(callSid: string, outcome: {
        outcome: PersonCallOutcome;
        reply: string;
    }): void;
    private reportPersonCall;
    private reportToCustomer;
    planRefusal(customerId: number): Promise<string | null>;
    overCallLimit(customerId: number): Promise<boolean>;
    settings(): Promise<VoiceSettings>;
    canCall(): Promise<boolean>;
    private base;
    streamUrl(): string;
    liveStreamUrl(): string;
    fromNumber(): Promise<string | null>;
    statusUrl(): string;
    sign(claims: Omit<VoiceTokenClaims, 'typ'>, ttlSeconds?: number): string;
    verify(token: string | null | undefined): VoiceTokenClaims | null;
    conversationFor(claims: VoiceTokenClaims): Promise<AiConversation>;
    started(claims: VoiceTokenClaims, conversation: AiConversation, callSid: string): Promise<AiCall>;
    private recordStart;
    prospectStarted(callSid: string, claims: VoiceTokenClaims): void;
    prospectEnded(callSid: string, durationSec: number): void;
    ended(callSid: string, extra: {
        recordingSid?: string | null;
        wav?: Buffer | null;
        error?: string | null;
    }): Promise<void>;
    callCustomer(input: {
        scope: BookScope;
        peer: string;
        purpose: CallPurpose;
        runId?: number | null;
        aiScheduleRunId?: number | null;
        script: string;
        contactId?: number | null;
        contactName?: string | null;
        about?: number | null;
    }): Promise<{
        callSid: string;
    } | {
        error: string;
    }>;
    onStatus(callSid: string, rawStatus: string, durationSec: number | null): Promise<void>;
    callsFor(scope: BookScope, before: Date | null, take: number): Promise<CallView[]>;
    recording(scope: BookScope, id: number): Promise<{
        body: Buffer;
        contentType: string;
        filename: string;
    }>;
    transcript(scope: BookScope, id: number): Promise<{
        lines: TranscriptLine[];
    }>;
}
export declare function toCallView(c: AiCall & {
    contact?: {
        name: string;
    } | null;
    customer?: {
        name: string;
    } | null;
}): CallView;
