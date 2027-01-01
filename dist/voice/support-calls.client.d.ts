import { ConfigService } from '@nestjs/config';
import type { ToolDefinition } from '../ai/openai.client';
export interface SupportCallStart {
    instructions: string;
    opening: string;
    tools: ToolDefinition[];
}
export declare class SupportCallsClient {
    private readonly config;
    constructor(config: ConfigService);
    start(callSid: string): Promise<SupportCallStart>;
    tool(callSid: string, name: string, args: string): Promise<string>;
    said(callSid: string, who: 'OWNER' | 'AI', text: string): Promise<void>;
    ended(callSid: string, durationSec: number): Promise<void>;
    private post;
}
