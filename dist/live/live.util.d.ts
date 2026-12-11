import type { ToolDefinition } from '../ai/openai.client';
export declare const LIVE_WS_PATH = "/api/live/ws";
export declare const LIVE_PHONE_PATH = "/api/live/phone";
export declare const LIVE_PHONE_TOKEN_TYPE = "live-phone";
export declare const LIVE_RING_SECONDS = 30;
export declare const LIVE_VOICES: readonly ["WEB", "PHONE"];
export type LiveVoice = (typeof LIVE_VOICES)[number];
export declare const LIVE_MAX_MINUTES = 30;
export declare const LIVE_WARN_BEFORE_MS: number;
export declare const COMMAND_TIMEOUT_MS = 15000;
export declare const FRAME_RESEND_MS = 20000;
export declare const FRAME_MAX_CHARS = 2000000;
export interface TranscriptLine {
    t: number;
    who: 'USER' | 'AGENT' | 'ACTION';
    text: string;
}
export declare function transcriptText(lines: readonly TranscriptLine[]): string;
export declare function parseTranscript(raw: string | null): TranscriptLine[];
export declare function transcriptForSummary(lines: readonly TranscriptLine[]): string;
export declare function clock(sec: number): string;
export interface PageElement {
    id: string;
    role: string;
    text: string;
}
export interface PageSnapshot {
    path: string;
    title: string;
    elements: PageElement[];
}
export interface PointerState {
    x: number;
    y: number;
    target: string | null;
}
export declare function contextNote(page: PageSnapshot | null, pointer: PointerState | null): string;
export declare function elementList(page: PageSnapshot, max?: number): string;
export declare function cleanPage(raw: unknown): PageSnapshot | null;
export declare function cleanOptions(raw: unknown): string | null;
export declare function cleanPointer(raw: unknown): PointerState | null;
export declare function cleanFrame(raw: unknown): string | null;
export declare const NAVIGABLE: {
    path: string;
    what: string;
}[];
export declare function navigablePath(raw: unknown): string | null;
export declare function guideHits(guide: string, query: string, max?: number): string;
export declare const HOW_A_BOOK_IS_DONE: string;
export interface BookFacts {
    statements: number;
    uploaded: number;
    reading: number;
    withProblems: number;
    unnamedRows: number;
    uncategorizedRows: number;
    filesWaiting: number;
    banksToSignIn: number;
}
export declare function nextSteps(f: BookFacts): string[];
export declare function liveInstructions(input: {
    customerName: string;
    language: string;
    bookName: string | null;
    phone?: boolean;
}): string;
export declare const SEE_SCREEN_TOOL: ToolDefinition;
export declare const POINT_AT_TOOL: ToolDefinition;
export declare const HIGHLIGHT_TOOL: ToolDefinition;
export declare const SCROLL_TOOL: ToolDefinition;
export declare const NAVIGATE_TOOL: ToolDefinition;
export declare const CLICK_TOOL: ToolDefinition;
export declare const TYPE_TEXT_TOOL: ToolDefinition;
export declare const BOOK_STATUS_TOOL: ToolDefinition;
export declare const LOOKUP_HELP_TOOL: ToolDefinition;
export declare const LIVE_REQUEST_FEATURE_TOOL: ToolDefinition;
export declare const END_SESSION_TOOL: ToolDefinition;
export declare const BROWSER_TOOLS: Set<string>;
export declare const LIVE_TOOLS: ToolDefinition[];
export declare function liveSessionConfig(input: {
    model: string;
    instructions: string;
    voice: string;
    tools: readonly ToolDefinition[];
    phone?: boolean;
}): {
    type: string;
    model: string;
    instructions: string;
    output_modalities: string[];
    audio: {
        input: {
            transcription: {
                model: string;
            };
            noise_reduction: {
                type: string;
            };
            turn_detection: {
                type: string;
                eagerness: string;
                create_response: boolean;
                interrupt_response: boolean;
            };
            format: {
                type: string;
            };
        } | {
            transcription: {
                model: string;
            };
            noise_reduction: {
                type: string;
            };
            turn_detection: {
                type: string;
                eagerness: string;
                create_response: boolean;
                interrupt_response: boolean;
            };
            format?: undefined;
        };
        output: {
            voice: string;
            format: {
                type: string;
            };
        } | {
            voice: string;
            format?: undefined;
        };
    };
    tools: {
        type: string;
        name: string;
        description: string;
        parameters: Record<string, unknown>;
    }[];
    tool_choice: string;
};
export declare function callIdFromLocation(location: string | null): string | null;
export interface CallAudio {
    path: string;
    offsetSec: number;
}
export declare function ffmpegArgs(input: string, output: string, audio?: CallAudio | null): string[];
export declare const liveVideoKey: (customerId: number, sessionId: number) => string;
export declare function audioArgs(input: string, output: string): string[];
export declare const TRANSCRIBE_MAX_BYTES: number;
export declare function recordingRequestText(details: string, max: number): string;
export declare function recordingCallLaml(url: string, token: string, lang: string | null | undefined): string;
