import { StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { CustomerRequestUser } from '../customer-auth/customer-jwt.strategy';
import { CreateFeatureRequestDto } from './dto/create-feature-request.dto';
import { SendRequestChatDto } from './dto/send-request-chat.dto';
import { SetRequestContactDto } from './dto/set-request-contact.dto';
import { FeatureRequestsService, type FeatureRequestView, type RequestChatMessageView } from './feature-requests.service';
type AuthedRequest = Request & {
    user: CustomerRequestUser;
};
export declare class FeatureRequestsController {
    private readonly requests;
    constructor(requests: FeatureRequestsService);
    list(req: AuthedRequest): Promise<FeatureRequestView[]>;
    create(req: AuthedRequest, dto: CreateFeatureRequestDto, files: Express.Multer.File[] | undefined): Promise<FeatureRequestView>;
    attachment(req: AuthedRequest, attachmentId: number, res: Response): Promise<StreamableFile>;
    removeAttachment(req: AuthedRequest, attachmentId: number): Promise<{
        ok: true;
    }>;
    addAttachments(req: AuthedRequest, id: number, files: Express.Multer.File[] | undefined): Promise<FeatureRequestView>;
    setContact(req: AuthedRequest, id: number, dto: SetRequestContactDto): Promise<FeatureRequestView>;
    chat(req: AuthedRequest, id: number): Promise<RequestChatMessageView[]>;
    sendChat(req: AuthedRequest, id: number, dto: SendRequestChatDto): Promise<RequestChatMessageView[]>;
    remove(req: AuthedRequest, id: number): Promise<{
        deleted: 'REQUEST' | 'LINK';
    }>;
    videoLink(req: AuthedRequest, videoId: number): Promise<{
        url: string;
    }>;
    video(videoId: number, token: string | undefined, range: string | undefined, res: Response): Promise<void>;
}
export {};
