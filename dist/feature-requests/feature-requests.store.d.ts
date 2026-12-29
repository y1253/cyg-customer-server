import type { PrismaService } from '../prisma/prisma.service';
export declare const FEATURE_STATUSES: readonly ["OPEN", "VIEWED", "PLANNED", "DONE", "DECLINED"];
export type FeatureStatus = (typeof FEATURE_STATUSES)[number];
export declare const FEATURE_TYPES: readonly ["BUG", "FEATURE"];
export type FeatureType = (typeof FEATURE_TYPES)[number];
export declare function cleanType(raw: unknown): FeatureType;
export declare const INCOMPLETE_STATUSES: readonly string[];
export declare const DEDUPE_MS: number;
export declare const SUMMARY_MAX = 200;
export declare const REQUEST_MAX = 4000;
export declare function cleanSummary(raw: string): string;
export declare const MESSAGE_STATUSES: readonly string[];
export declare function requestLink(base: string, requestId: number): string;
export declare function featureStatusText(status: string, summary: string, note: string | null, more?: {
    comments?: readonly string[];
    link?: string | null;
}): string;
export declare function featureCommentText(summary: string, comments: readonly string[], link: string | null): string;
export declare function featureChatText(summary: string, texts: readonly string[], link: string | null): string;
export declare const FEATURE_CHAT_SUBJECT = "A message from our team \u2014 reply on your request";
export declare const FEATURE_COMMENT_SUBJECT = "A message from our team about your request";
export declare function featureStatusSubject(status: string): string;
export declare function requestsPerDay(): number;
export declare const TYPED_WINDOW_MS: number;
export declare function mayAddRequest(prisma: PrismaService, customerId: number, now?: Date): Promise<boolean>;
export declare const REQUEST_CONTACT_METHODS: readonly ["CALL", "SMS", "EMAIL"];
export type RequestContactMethod = (typeof REQUEST_CONTACT_METHODS)[number];
export declare function defaultContactMethod(preferredContact: string | null): RequestContactMethod;
export type StatusChannel = RequestContactMethod;
export interface StatusTarget {
    channel: StatusChannel;
    to: string;
}
export declare function statusTargets(method: RequestContactMethod, contact: {
    email: string | null;
    phone: string | null;
}, can: {
    sms: boolean;
    call: boolean;
}, origin: {
    channel: string;
    peer: string | null;
}): StatusTarget[];
