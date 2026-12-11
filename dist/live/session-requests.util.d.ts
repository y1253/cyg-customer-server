import type { FeatureType } from '../feature-requests/feature-requests.store';
export interface SessionRequest {
    filedId: number | null;
    type: FeatureType;
    summary: string;
    request: string;
    startSec: number;
    endSec: number;
}
export interface SessionWriteUp {
    summary: string;
    requests: SessionRequest[];
}
export declare const SESSION_SUMMARY_SCHEMA: {
    readonly name: "live_session_summary";
    readonly schema: {
        readonly type: "object";
        readonly properties: {
            readonly summary: {
                readonly type: "string";
                readonly description: "A clear summary for the team: what the customer showed and asked, what the agent showed or answered, and how it ended. 2–6 short sentences.";
            };
            readonly requests: {
                readonly type: "array";
                readonly description: "Every SEPARATE bug or feature the customer asked for, in the order asked — [] when there is none (a question answered, something that already exists). The same ask repeated is ONE item.";
                readonly items: {
                    readonly type: "object";
                    readonly properties: {
                        readonly filedId: {
                            readonly type: readonly ["integer", "null"];
                            readonly description: "The id of the request the agent already filed for this ask (from FILED REQUESTS), else null.";
                        };
                        readonly type: {
                            readonly type: "string";
                            readonly enum: readonly ["BUG", "FEATURE"];
                            readonly description: "BUG = something in the app is broken; FEATURE = something new they want.";
                        };
                        readonly summary: {
                            readonly type: "string";
                            readonly description: "A short title, at most 12 words.";
                        };
                        readonly request: {
                            readonly type: "string";
                            readonly description: "The request in clear sentences, in the language they spoke — what they want or what goes wrong, where in the app, the steps they took — only what they said.";
                        };
                        readonly startSec: {
                            readonly type: "number";
                            readonly description: "When they start showing / explaining THIS ask (seconds, from the [mm:ss] times).";
                        };
                        readonly endSec: {
                            readonly type: "number";
                            readonly description: "When they are done with it (seconds).";
                        };
                    };
                    readonly required: readonly ["filedId", "type", "summary", "request", "startSec", "endSec"];
                    readonly additionalProperties: false;
                };
            };
        };
        readonly required: readonly ["summary", "requests"];
        readonly additionalProperties: false;
    };
};
export declare const SESSION_SUMMARY_SYSTEM: string;
export declare const RECORDING_REQUESTS_SCHEMA: {
    readonly name: "recording_requests";
    readonly schema: {
        readonly type: "object";
        readonly properties: {
            readonly requests: {
                readonly type: "array";
                readonly description: "Every SEPARATE bug or feature the customer asked for, in the order asked — [] when there is none (a question answered, something that already exists). The same ask repeated is ONE item.";
                readonly items: {
                    readonly type: "object";
                    readonly properties: {
                        readonly filedId: {
                            readonly type: readonly ["integer", "null"];
                            readonly description: "The id of the request the agent already filed for this ask (from FILED REQUESTS), else null.";
                        };
                        readonly type: {
                            readonly type: "string";
                            readonly enum: readonly ["BUG", "FEATURE"];
                            readonly description: "BUG = something in the app is broken; FEATURE = something new they want.";
                        };
                        readonly summary: {
                            readonly type: "string";
                            readonly description: "A short title, at most 12 words.";
                        };
                        readonly request: {
                            readonly type: "string";
                            readonly description: "The request in clear sentences, in the language they spoke — what they want or what goes wrong, where in the app, the steps they took — only what they said.";
                        };
                        readonly startSec: {
                            readonly type: "number";
                            readonly description: "When they start showing / explaining THIS ask (seconds, from the [mm:ss] times).";
                        };
                        readonly endSec: {
                            readonly type: "number";
                            readonly description: "When they are done with it (seconds).";
                        };
                    };
                    readonly required: readonly ["filedId", "type", "summary", "request", "startSec", "endSec"];
                    readonly additionalProperties: false;
                };
            };
        };
        readonly required: readonly ["requests"];
        readonly additionalProperties: false;
    };
};
export declare const RECORDING_REQUESTS_SYSTEM: string;
export declare function parseWriteUp(raw: string, filedIds?: readonly number[]): SessionWriteUp | null;
export declare const PIECE_PAD_SEC = 3;
export declare const PIECE_MIN_SEC = 5;
export interface Piece {
    start: number;
    end: number;
    whole: boolean;
}
export declare function sessionPieces(segments: ReadonlyArray<{
    startSec: number;
    endSec: number;
}>, durationSec: number | null): Piece[];
export declare function pieceAroundFiling(filedAtSec: number, durationSec: number | null): {
    startSec: number;
    endSec: number;
};
export declare const pieceVideoKey: (customerId: number, sessionId: number, requestId: number) => string;
export declare function pieceArgs(input: string, output: string, start: number, end: number): string[];
export declare function timedLines(segments: ReadonlyArray<{
    start: number;
    text: string;
}>): Array<{
    t: number;
    who: 'USER';
    text: string;
}>;
