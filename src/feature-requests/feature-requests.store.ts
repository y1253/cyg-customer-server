import type { PrismaService } from '../prisma/prisma.service';

/**
 * step12e: a feature request's status — staff set it in the internal app. Shown as
 * Submitted (OPEN), Viewed, Planned, Complete (DONE), Declined (2026-12-09).
 */
export const FEATURE_STATUSES = [
  'OPEN',
  'VIEWED',
  'PLANNED',
  'DONE',
  'DECLINED',
] as const;
export type FeatureStatus = (typeof FEATURE_STATUSES)[number];

/** 2026-12-09: what kind of request it is. */
export const FEATURE_TYPES = ['BUG', 'FEATURE'] as const;
export type FeatureType = (typeof FEATURE_TYPES)[number];

/** A type from the outside (a tool argument, a body): anything else is a FEATURE. */
export function cleanType(raw: unknown): FeatureType {
  return raw === 'BUG' ? 'BUG' : 'FEATURE';
}

/** Not finished yet: the bug button's badge counts these. */
export const INCOMPLETE_STATUSES: readonly string[] = [
  'OPEN',
  'VIEWED',
  'PLANNED',
];

/** The same ask twice in one conversation this soon is one request, not two (`RequestFilerService`). */
export const DEDUPE_MS = 10 * 60_000;

export const SUMMARY_MAX = 200;
export const REQUEST_MAX = 4_000;

/** A short one-line title: whitespace folded, clipped to the column. */
export function cleanSummary(raw: string): string {
  const one = raw.replace(/\s+/g, ' ').trim();
  return one.length > SUMMARY_MAX ? `${one.slice(0, SUMMARY_MAX - 1)}…` : one;
}

/** 2026-12-12: the statuses a customer is told about (OPEN is where every request starts). */
export const MESSAGE_STATUSES: readonly string[] = [
  'VIEWED',
  'PLANNED',
  'DONE',
  'DECLINED',
];

/**
 * step8 (2026-12-20, request #36): the page that opens ONE request on Building together
 * (`base` = PUBLIC_BASE_URL). Every update message ends with it. step11 (2026-12-28): it opens
 * the request's private chat (`&chat=1`), where they reply to the team.
 */
export function requestLink(base: string, requestId: number): string {
  return `${base.replace(/\/+$/, '')}/dashboard/building-together?request=${requestId}&chat=1`;
}

/** The team's comments, quoted ("…" "…"). */
function quoted(comments: readonly string[]): string {
  return comments.map((c) => `"${c.trim().replace(/\s+/g, ' ')}"`).join(' ');
}

/** What the customer is told when staff move their request to `status`. */
export function featureStatusText(
  status: string,
  summary: string,
  note: string | null,
  more: { comments?: readonly string[]; link?: string | null } = {},
): string {
  const extra = note?.trim();
  // step8 (2026-12-20): the note is labelled, new comments go along, the link ends it.
  const comments = (more.comments ?? []).filter((c) => c.trim());
  const tail =
    (extra ? ` From the team: ${extra}` : '') +
    (comments.length ? ` Message from the team: ${quoted(comments)}` : '') +
    (more.link ? ` Reply or see it here: ${more.link}` : '');
  switch (status) {
    case 'VIEWED':
      return `CYG Finance: our team has seen your request — ${summary}. We'll let you know when it moves forward.${tail}`;
    case 'PLANNED':
      return `CYG Finance: your request is planned — ${summary}. We'll tell you when it is available.${tail}`;
    case 'DECLINED':
      return `CYG Finance: we won't be building your request for now — ${summary}.${tail}`;
    default:
      return `Good news from CYG Finance — what you asked for is now available: ${summary}.${tail}`;
  }
}

/** step8 (2026-12-20, request #36): a comment from the team, with no status change. */
export function featureCommentText(
  summary: string,
  comments: readonly string[],
  link: string | null,
): string {
  return (
    `CYG Finance: our team wrote about your request — ${summary}: ${quoted(comments)}` +
    (link ? ` Reply or see it here: ${link}` : '')
  );
}

/**
 * step11 (2026-12-28): a PRIVATE message from the team to this one customer (their request's
 * chat), with the link where they answer.
 */
export function featureChatText(
  summary: string,
  texts: readonly string[],
  link: string | null,
): string {
  return (
    `CYG Finance: a message from our team about your request — ${summary}: ${quoted(texts)}` +
    (link ? ` Reply here: ${link}` : '')
  );
}

export const FEATURE_CHAT_SUBJECT = 'A message from our team — reply on your request';

export const FEATURE_COMMENT_SUBJECT = 'A message from our team about your request';

/** The email subject for a status message. */
export function featureStatusSubject(status: string): string {
  switch (status) {
    case 'VIEWED':
      return 'We have seen your request';
    case 'PLANNED':
      return 'Your request is planned';
    case 'DECLINED':
      return 'An update on your request';
    default:
      return 'What you asked for is now available';
  }
}

/**
 * Requests a customer may type on the My requests page (or record with the bug button —
 * both count) per `TYPED_WINDOW_MS`: `REQUESTS_PER_DAY` in the .env, 10,000 when unset.
 */
export function requestsPerDay(): number {
  const n = Number(process.env.REQUESTS_PER_DAY);
  return Number.isFinite(n) && n > 0 ? n : 10_000;
}
export const TYPED_WINDOW_MS = 24 * 60 * 60_000;

/** The customer may still type or record a request today (`REQUESTS_PER_DAY`). */
export async function mayAddRequest(
  prisma: PrismaService,
  customerId: number,
  now: Date = new Date(),
): Promise<boolean> {
  // step8: counted on the customer's links (a request they joined counts too).
  const recent = await prisma.featureRequestCustomer.count({
    where: {
      customerId,
      channel: { in: ['FORM', 'RECORD'] },
      createdAt: { gte: new Date(now.getTime() - TYPED_WINDOW_MS) },
    },
  });
  return recent < requestsPerDay();
}

/**
 * 2026-12-13: how a request's status updates reach its customer — chosen per request on
 * Building together (`FeatureRequestCustomer.contactMethod`), NULL = their account's choice.
 * WhatsApp is not one: its 24-hour window has usually closed by the time a status changes.
 */
export const REQUEST_CONTACT_METHODS = ['CALL', 'SMS', 'EMAIL'] as const;
export type RequestContactMethod = (typeof REQUEST_CONTACT_METHODS)[number];

/** What "default" means for a request: the account's preferred contact (WhatsApp = a text). */
export function defaultContactMethod(
  preferredContact: string | null,
): RequestContactMethod {
  if (preferredContact === 'CALL') return 'CALL';
  if (preferredContact === 'SMS' || preferredContact === 'WHATSAPP')
    return 'SMS';
  return 'EMAIL';
}

export type StatusChannel = RequestContactMethod;
export interface StatusTarget {
  channel: StatusChannel;
  to: string;
}

/**
 * Where a status message goes, in the order to try (2026-12-13): the request's method first,
 * then the others we can reach — a call falls back to a text, a text to an email, an email
 * (an account opened by phone has none) to a text. Nothing we can reach → back to the phone
 * that asked, when it came by text. Empty = no one to tell.
 */
export function statusTargets(
  method: RequestContactMethod,
  contact: { email: string | null; phone: string | null },
  can: { sms: boolean; call: boolean },
  origin: { channel: string; peer: string | null },
): StatusTarget[] {
  const call =
    can.call && contact.phone
      ? [{ channel: 'CALL' as const, to: contact.phone }]
      : [];
  const sms =
    can.sms && contact.phone
      ? [{ channel: 'SMS' as const, to: contact.phone }]
      : [];
  const email = contact.email
    ? [{ channel: 'EMAIL' as const, to: contact.email }]
    : [];
  const order: StatusTarget[] =
    method === 'CALL'
      ? [...call, ...sms, ...email]
      : method === 'SMS'
        ? [...sms, ...email]
        : [...email, ...sms];
  if (order.length) return order;
  if (origin.channel === 'SMS' && origin.peer && can.sms)
    return [{ channel: 'SMS', to: origin.peer }];
  return [];
}
