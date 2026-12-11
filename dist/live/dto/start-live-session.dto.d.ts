import { type LiveVoice } from '../live.util';
export declare class StartLiveSessionDto {
    voice?: LiveVoice;
    sdp?: string;
    bookId?: number;
}
