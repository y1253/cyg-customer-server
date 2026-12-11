import type { Request } from 'express';
import type { CustomerRequestUser } from '../customer-auth/customer-jwt.strategy';
import { StartLiveSessionDto } from './dto/start-live-session.dto';
import { StartRecordingDto } from './dto/start-recording.dto';
import { LiveService } from './live.service';
type AuthedRequest = Request & {
    user: CustomerRequestUser;
};
export declare class LiveController {
    private readonly live;
    constructor(live: LiveService);
    start(req: AuthedRequest, dto: StartLiveSessionDto): Promise<{
        sessionId: number;
        sdp: string | null;
    }>;
    record(req: AuthedRequest, dto: StartRecordingDto): Promise<{
        sessionId: number;
        maxMinutes: number;
    }>;
    stop(req: AuthedRequest, id: number): void;
}
export {};
