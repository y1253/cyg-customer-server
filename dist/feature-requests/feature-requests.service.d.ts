import { CustomerMessenger } from '../messaging/customer-messenger.service';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulesService } from '../schedules/schedules.service';
import { type FeatureType } from './feature-requests.store';
import { RequestFilerService } from './request-filer.service';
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
    people: number;
    queuePosition: number | null;
    queueTotal: number;
    writing: boolean;
}
export declare class FeatureRequestsService {
    private readonly prisma;
    private readonly messenger;
    private readonly schedules;
    private readonly filer;
    private readonly logger;
    private ticking;
    constructor(prisma: PrismaService, messenger: CustomerMessenger, schedules: SchedulesService, filer: RequestFilerService);
    listForCustomer(customerId: number): Promise<FeatureRequestView[]>;
    createForCustomer(customerId: number, input: {
        summary: string;
        request?: string;
        type?: FeatureType;
    }): Promise<FeatureRequestView>;
    tick(): Promise<void>;
    private notify;
}
