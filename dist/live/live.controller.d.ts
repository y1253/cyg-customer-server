import type { Request } from 'express';
import type { CustomerRequestUser } from '../customer-auth/customer-jwt.strategy';
import { StartLiveSessionDto } from './dto/start-live-session.dto';
import { StartRecordingDto } from './dto/start-recording.dto';
import { LiveService, type LiveSessionView } from './live.service';
import type { TranscriptLine } from './live.util';
type AuthedRequest = Request & {
    user: CustomerRequestUser;
};
export declare class LiveController {
    private readonly live;
    constructor(live: LiveService);
    list(req: AuthedRequest): Promise<LiveSessionView[]>;
    start(req: AuthedRequest, dto: StartLiveSessionDto): Promise<{
        sessionId: number;
        sdp: string;
    }>;
    record(req: AuthedRequest, dto: StartRecordingDto): Promise<{
        sessionId: number;
        maxMinutes: number;
    }>;
    stop(req: AuthedRequest, id: number): void;
    transcript(req: AuthedRequest, id: number): Promise<TranscriptLine[]>;
}
export {};
