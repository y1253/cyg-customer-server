import { ConfigService } from '@nestjs/config';
import type { AiConversation, AiMessage } from '@prisma/client';
import { SubscriptionService } from '../billing/subscription.service';
import { OpenAiClient } from '../ai/openai.client';
import { AttachmentProcessorService } from '../bookkeeping/attachment-processor.service';
import { AttachmentsService, type AttachmentView } from '../bookkeeping/attachments.service';
import { type BookScope } from '../bookkeeping/scope';
import { PrismaService } from '../prisma/prisma.service';
import { AssistantTools, type AgentAction } from './assistant-tools';
import { type Channel } from './assistant-prompt';
import { CommunicationsHistory } from './communications-history.service';
import { InstructionsService } from './instructions.service';
import { RulesService } from './rules.service';
export interface MessageFileView {
    id: number;
    filename: string;
    role: string;
    live: boolean;
}
export interface AssistantMessageView {
    id: number;
    role: 'USER' | 'ASSISTANT';
    channel: Channel;
    text: string;
    warning: string | null;
    actions: AgentAction[] | null;
    createdAt: string;
    files?: MessageFileView[];
}
export interface ConversationView {
    id: number;
    channel: Channel;
    title: string | null;
    peer: string | null;
    attachmentId: number | null;
    statementId: number | null;
    lastMessageAt: string;
    preview: string | null;
}
export interface ChatResult {
    conversationId: number;
    message: AssistantMessageView;
    reply: AssistantMessageView;
}
export declare const MAX_TOOL_ROUNDS = 6;
export declare const HISTORY = 20;
export declare const VOICE_HISTORY = 10;
export declare const FAILED_REPLY = "Sorry \u2014 I couldn't answer that right now. Please try again in a minute.";
export declare const CHAT_READ_WAIT_MS = 75000;
export declare function fileContext(a: AttachmentView): {
    voiceNote?: boolean | undefined;
    id: number;
    filename: string;
    type: import("@prisma/client").$Enums.AttachmentKind | "PAYMENT_NOTE" | "BANK_STATEMENT";
    status: import("@prisma/client").$Enums.AttachmentStatus;
    whatItIs: string | null;
    total: number | null;
    date: string | null;
    payee: string | null;
    filedTo: {
        id: number;
        name: string;
        amount: number;
        date: string | null;
    } | null;
    note: string | null;
    writtenOnIt: string | null;
};
export declare function attachmentContext(file: AttachmentView): {
    id: number;
    filename: string;
    kind: import("@prisma/client").$Enums.AttachmentKind;
    status: import("@prisma/client").$Enums.AttachmentStatus;
    whyNotMatched: string | null;
    reading: import("../bookkeeping/attachment-extractor").AttachmentReading | null;
    total: number | null;
    texted: string | null;
    attachedTo: {
        id: number;
        name: string | null;
        description: string;
        amount: number;
        date: string | null;
        statementId: number;
        statementLabel: string;
        splitCount: number;
    } | null;
    source: string;
    cutFromBiggerImage: boolean;
    otherDocumentsOfSameImage: number[];
    howItWasRead: import("../bookkeeping/attachment-extractor").ReadingPipeline | null;
};
export declare function toMessageView(m: AiMessage): AssistantMessageView;
export interface LoopResult {
    text: string;
    actions: AgentAction[];
    warning: string | null;
    touched: number[];
}
export declare class AssistantService {
    private readonly prisma;
    private readonly config;
    private readonly openai;
    private readonly tools;
    private readonly rules;
    private readonly attachments;
    private readonly processor;
    private readonly instructions?;
    private readonly history?;
    private readonly subscriptions?;
    private readonly logger;
    constructor(prisma: PrismaService, config: ConfigService, openai: OpenAiClient, tools: AssistantTools, rules: RulesService, attachments: AttachmentsService, processor: AttachmentProcessorService, instructions?: InstructionsService | undefined, history?: CommunicationsHistory | undefined, subscriptions?: SubscriptionService | undefined);
    get enabled(): boolean;
    assertEnabled(): void;
    private model;
    private dailyLimit;
    chat(scope: BookScope, text: string, conversationId?: number, attachmentIds?: number[]): Promise<ChatResult>;
    fileLabel(n: number): string;
    filesMessage(scope: BookScope, text: string | null, ids: number[], sent?: number): Promise<{
        words: string;
        files: unknown[];
    }>;
    attachmentMessages(scope: BookScope, attachmentId: number): Promise<AssistantMessageView[]>;
    withFiles(rows: AiMessage[]): Promise<AssistantMessageView[]>;
    attachmentThread(scope: BookScope, attachmentId: number): Promise<{
        conversationId: number | null;
        messages: AssistantMessageView[];
    }>;
    attachmentChat(scope: BookScope, attachmentId: number, text: string): Promise<ChatResult>;
    threadFor(scope: BookScope, target: {
        statementId?: number;
        attachmentId?: number;
    }): Promise<AiConversation>;
    copyCallToChat(chatId: number, voiceConversationId: number, customerId: number, since: Date): Promise<void>;
    statementThread(scope: BookScope, statementId: number): Promise<{
        conversationId: number | null;
        messages: AssistantMessageView[];
    }>;
    statementChat(scope: BookScope, statementId: number, text: string): Promise<ChatResult>;
    private ownStatement;
    private statementContext;
    conversations(scope: BookScope): Promise<ConversationView[]>;
    messages(scope: BookScope, conversationId: number): Promise<AssistantMessageView[]>;
    private ownConversation;
    respond(conversation: AiConversation, text: string, opts?: {
        attachment?: unknown;
        attachmentIds?: number[];
        files?: unknown[];
    }): Promise<ChatResult>;
    private run;
    private runChat;
    followUp(conversation: AiConversation, note: string, channel: 'SMS' | 'EMAIL'): Promise<LoopResult | null>;
    private loop;
    runTask(scope: BookScope, task: string, channel: 'SMS' | 'EMAIL' | 'VOICE'): Promise<string | null>;
    promptFor(conversation: AiConversation, extra?: {
        attachment?: unknown;
        files?: unknown[];
        note?: string;
        about?: number | null;
    }): Promise<string>;
    isOverLimit(customerId: number): Promise<boolean>;
    limitLine(customerId: number): Promise<string | null>;
    assertUnderCost(customerId: number): Promise<void>;
    private overLimit;
    private nameUnknown;
    private ownEmail;
    private preferredContact;
    private bookLabel;
    save(conversation: AiConversation, role: 'USER' | 'ASSISTANT', text: string, extra?: {
        actions?: AgentAction[];
        warning?: string | null;
        attachmentIds?: number[];
        actedOn?: number[];
    }): Promise<AiMessage>;
    private link;
}
