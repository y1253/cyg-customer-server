import { OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Response } from 'express';
import { CustomerMessenger } from '../messaging/customer-messenger.service';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulesService } from '../schedules/schedules.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { VoiceCallsService } from '../voice/voice-calls.service';
import { type FeatureType, type RequestContactMethod } from './feature-requests.store';
import { RequestFilerService } from './request-filer.service';
import { RequestQueueService } from './request-queue.service';
export interface StagedRequestFile {
    path: string;
    originalname: string;
    size: number;
}
export interface RequestAttachmentView {
    id: number;
    filename: string;
    mimeType: string;
    sizeBytes: number;
}
export interface RequestVideoView {
    id: number;
    status: string;
}
export interface FeatureRequestView {
    id: number;
    summary: string;
    request: string;
    status: string;
    type: string;
    staffNote: string | null;
    comments: {
        id: number;
        text: string;
        createdAt: string;
    }[];
    channel: string;
    book: string | null;
    createdAt: string;
    updatedAt: string;
    viewedAt: string | null;
    plannedAt: string | null;
    declinedAt: string | null;
    doneAt: string | null;
    people: number;
    queuePosition: number | null;
    contactMethod: RequestContactMethod | null;
    defaultContact: RequestContactMethod;
    writing: boolean;
    videos: RequestVideoView[];
    attachments: RequestAttachmentView[];
    chatCount: number;
    chatUnread: number;
}
export interface RequestChatMessageView {
    id: number;
    direction: 'IN' | 'OUT';
    text: string;
    createdAt: string;
}
export declare function removablePieceKeys(pieces: {
    videoKey: string | null;
    liveSession: {
        videoKey: string | null;
    };
}[]): string[];
export declare class FeatureRequestsService implements OnModuleInit {
    private readonly prisma;
    private readonly messenger;
    private readonly schedules;
    private readonly filer;
    private readonly queue;
    private readonly storage;
    private readonly jwt;
    private readonly voice;
    private readonly config?;
    private readonly logger;
    private ticking;
    constructor(prisma: PrismaService, messenger: CustomerMessenger, schedules: SchedulesService, filer: RequestFilerService, queue: RequestQueueService, storage: ObjectStorageService, jwt: JwtService, voice: VoiceCallsService, config?: ConfigService | undefined);
    private linkTo;
    private claimComments;
    onModuleInit(): void;
    listForCustomer(customerId: number): Promise<FeatureRequestView[]>;
    private chatSummaries;
    private ownLink;
    chatForCustomer(customerId: number, requestId: number): Promise<RequestChatMessageView[]>;
    sendChatForCustomer(customerId: number, requestId: number, text: string): Promise<RequestChatMessageView[]>;
    createForCustomer(customerId: number, input: {
        summary: string;
        request?: string;
        type?: FeatureType;
    }, files?: StagedRequestFile[]): Promise<FeatureRequestView>;
    addAttachments(customerId: number, requestId: number, files: StagedRequestFile[]): Promise<FeatureRequestView>;
    setContact(customerId: number, requestId: number, method: RequestContactMethod | null): Promise<FeatureRequestView>;
    removeAttachment(customerId: number, attachmentId: number): Promise<void>;
    attachmentFile(customerId: number, attachmentId: number): Promise<{
        stream: NodeJS.ReadableStream;
        size: number;
        mimeType: string;
        filename: string;
    }>;
    private ownAttachment;
    private storeFiles;
    private saveOnLink;
    private deleteKeys;
    removeForCustomer(customerId: number, id: number): Promise<{
        deleted: 'REQUEST' | 'LINK';
    }>;
    private videoKeyOf;
    videoLink(customerId: number, videoId: number): Promise<{
        url: string;
    }>;
    streamVideo(videoId: number, token: string, range: string | undefined, res: Response): Promise<void>;
    tick(): Promise<void>;
    private commentTick;
    private chatTick;
    private notify;
    private sendTo;
    private callMissed;
}
