export declare const RECORDING_MAX_BYTES: number;
export declare const RECORDING_GRACE_MS = 15000;
export declare class LiveRecording {
    readonly sessionId: number;
    readonly path: string;
    private readonly logger;
    private stream;
    private bytes;
    startedAt: number | null;
    private closed;
    private done;
    readonly ended: Promise<void>;
    constructor(sessionId: number, path: string);
    markStart(): void;
    get hasData(): boolean;
    write(chunk: Buffer): void;
    end(): Promise<void>;
    waitForEnd(): Promise<void>;
}
