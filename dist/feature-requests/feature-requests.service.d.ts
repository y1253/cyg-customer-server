import { JwtService } from '@nestjs/jwt';
import type { Response } from 'express';
import { CustomerMessenger } from '../messaging/customer-messenger.service';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulesService } from '../schedules/schedules.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { type FeatureType } from './feature-requests.store';
export interface FeatureRequestView {
    id: number;
    summary: string;
    request: string;
    status: string;
    type: string;
    staffNote: string | null;
    channel: string;
    book: string | null;
    createdAt: string;
    updatedAt: string;
    viewedAt: string | null;
    plannedAt: string | null;
    declinedAt: string | null;
    doneAt: string | null;
    video: {
        status: string;
        hasVideo: boolean;
    } | null;
}
export declare class FeatureRequestsService {
    private readonly prisma;
    private readonly messenger;
    private readonly schedules;
    private readonly storage;
    private readonly jwt;
    private readonly logger;
    private ticking;
    constructor(prisma: PrismaService, messenger: CustomerMessenger, schedules: SchedulesService, storage: ObjectStorageService, jwt: JwtService);
    listForCustomer(customerId: number): Promise<FeatureRequestView[]>;
    createForCustomer(customerId: number, input: {
        summary: string;
        request?: string;
        type?: FeatureType;
    }): Promise<FeatureRequestView>;
    private videoKeyOf;
    videoLink(customerId: number, id: number): Promise<{
        url: string;
    }>;
    streamVideo(id: number, token: string, range: string | undefined, res: Response): Promise<void>;
    tick(): Promise<void>;
    private notify;
}
