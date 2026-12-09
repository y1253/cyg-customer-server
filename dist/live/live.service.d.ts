import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type WebSocket from 'ws';
import { OpenAiClient } from '../ai/openai.client';
import { AiUsageService } from '../ai-usage/ai-usage.service';
import { AssistantService } from '../assistant/assistant.service';
import { type FeatureType } from '../feature-requests/feature-requests.store';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { VoiceCallsService } from '../voice/voice-calls.service';
import { LiveRun, type LiveRunHost } from './live-run';
type Json = Record<string, unknown>;
export interface LiveSocket {
    ws: WebSocket;
    customerId: number;
    recordingFor: number | null;
}
export interface LiveSessionView {
    id: number;
    status: string;
    startedAt: string;
    endedAt: string | null;
    durationSec: number | null;
    summary: string | null;
    hasVideo: boolean;
    voiceChannel: string;
    request: {
        id: number;
        summary: string;
        status: string;
    } | null;
}
export declare class LiveService implements LiveRunHost, OnModuleInit, OnModuleDestroy {
    private readonly prisma;
    private readonly config;
    private readonly assistant;
    private readonly openai;
    private readonly storage;
    private readonly usageService;
    private readonly voice;
    private readonly logger;
    private readonly sockets;
    private readonly runs;
    private readonly finishing;
    private readonly recordings;
    private readonly pending;
    constructor(prisma: PrismaService, config: ConfigService, assistant: AssistantService, openai: OpenAiClient, storage: ObjectStorageService, usageService: AiUsageService, voice: VoiceCallsService);
    onModuleInit(): Promise<void>;
    onModuleDestroy(): void;
    private get key();
    addSocket(s: LiveSocket): void;
    removeSocket(s: LiveSocket): void;
    private broadcast;
    private runOf;
    onMessage(s: LiveSocket, msg: Json): void;
    onBinary(s: LiveSocket, chunk: Buffer): void;
    command(run: LiveRun, action: Json, timeoutMs: number): Promise<Json | null>;
    private bookFacts;
    tool(run: LiveRun, name: string, args: Json): Promise<string>;
    usage(run: LiveRun, kind: 'realtime' | 'transcribe', usage: unknown): void;
    ended(run: LiveRun, reason: string): void;
    start(customerId: number, input: {
        sdp: string;
        bookId?: number;
    }): Promise<{
        sessionId: number;
        sdp: string;
    }>;
    stop(customerId: number, sessionId: number): void;
    private hangUp;
    private finish;
    private makeVideo;
    private summarize;
    private fileRequest;
    private activeRecording;
    startRecording(customerId: number, input: {
        type: FeatureType;
        summary?: string;
        details?: string;
        bookId?: number;
    }): Promise<{
        sessionId: number;
        maxMinutes: number;
    }>;
    private endRecording;
    private finishRecording;
    private transcribeRecording;
    private recordingTitle;
    list(customerId: number): Promise<LiveSessionView[]>;
    transcript(customerId: number, id: number): Promise<import("./live.util").TranscriptLine[]>;
}
export {};
