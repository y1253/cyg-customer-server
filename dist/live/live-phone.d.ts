import type WebSocket from 'ws';
import type { CallAudio } from './live.util';
export declare class LivePhoneLine {
    private readonly ws;
    onStart: (token: string | null, callSid: string | null) => void;
    onAudio: (payload: string) => void;
    onStop: () => void;
    streamSid: string | null;
    callSid: string | null;
    startedAt: number | null;
    private readonly customer;
    private readonly agent;
    private stopped;
    constructor(ws: WebSocket);
    get open(): boolean;
    onMessage(text: string): void;
    play(delta: string): void;
    clear(): void;
    close(): void;
    private stop;
    private send;
    get seconds(): number;
    writeWav(path: string, recordingStartedAt: number | null): Promise<CallAudio | null>;
}
