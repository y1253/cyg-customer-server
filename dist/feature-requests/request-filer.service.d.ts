import { ConfigService } from '@nestjs/config';
import { OpenAiClient } from '../ai/openai.client';
import { PrismaService } from '../prisma/prisma.service';
import { type FeatureType } from './feature-requests.store';
import { RequestQueueService } from './request-queue.service';
export interface RequestScope {
    customerId: number;
    bookId: number | null;
    companyId: number | null;
}
export interface FileRequestInput {
    scope: RequestScope;
    channel: string;
    conversationId: number | null;
    messageId: number | null;
    type: FeatureType;
    summary: string;
    request: string;
    video?: {
        liveSessionId: number;
        startSec: number;
        endSec: number | null;
    };
}
export interface FiledRequest {
    id: number;
    summary: string;
    joined: boolean;
    videoId: number | null;
}
export declare class RequestFilerService {
    private readonly prisma;
    private readonly openai;
    private readonly config;
    private readonly queue;
    private readonly logger;
    constructor(prisma: PrismaService, openai: OpenAiClient, config: ConfigService, queue: RequestQueueService);
    file(input: FileRequestInput, now?: Date): Promise<FiledRequest>;
    private findSame;
    private generalize;
    private ask;
    private linkData;
    private statusOf;
    private newestCommentId;
    private link;
}
