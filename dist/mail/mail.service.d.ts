import { ConfigService } from '@nestjs/config';
export declare const CUSTOMER_SYSTEM_TOKEN_TYPE = "customer-system";
export type MailKind = 'NOTIFICATION' | 'AGENT';
export interface MailMessage {
    kind?: MailKind;
    to: string;
    subject: string;
    text: string;
    html?: string;
    replyTo?: string;
    fromName?: string;
    attachments?: Array<{
        filename: string;
        content: Buffer;
        contentType?: string;
    }>;
}
export declare class MailService {
    private readonly config;
    private readonly logger;
    constructor(config: ConfigService);
    get configured(): boolean;
    send(opts: MailMessage): Promise<void>;
    addresses(): Promise<SystemAddresses>;
    private secret;
    private base;
    private token;
}
export interface SystemAddresses {
    agent: string | null;
    notification: string | null;
}
export declare function systemAddresses(config: ConfigService): Promise<SystemAddresses>;
