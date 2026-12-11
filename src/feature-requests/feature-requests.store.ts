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

/** What the customer is told once staff mark the request DONE. */
export function featureDoneText(summary: string, note: string | null): string {
  const extra = note?.trim();
  return `Good news from CYG Finance — what you asked for is now available: ${summary}.${extra ? ` ${extra}` : ''}`;
}

/**
 * Requests a customer may type on the My requests page (or record with the bug button —
 * both count) per `TYPED_WINDOW_MS`.
 */
export const TYPED_PER_DAY = 10;
export const TYPED_WINDOW_MS = 24 * 60 * 60_000;

/** The customer may still type or record a request today (`TYPED_PER_DAY`). */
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
  return recent < TYPED_PER_DAY;
}

export type DoneChannel = 'SMS' | 'EMAIL';

/**
 * Where the "it's available now" message goes: back to the phone that asked when it came
 * by text (a reply then has context), else the customer's preferred contact. WhatsApp is
 * not used — its 24-hour window has usually closed by the time a feature ships.
 */
export function doneTarget(
  origin: { channel: string; peer: string | null },
  smsConfigured: boolean,
  preferred: { channel: string | null; to: string | null },
): { channel: DoneChannel; to: string } | null {
  if (origin.channel === 'SMS' && origin.peer && smsConfigured)
    return { channel: 'SMS', to: origin.peer };
  if (
    (preferred.channel === 'SMS' || preferred.channel === 'EMAIL') &&
    preferred.to
  )
    return { channel: preferred.channel, to: preferred.to };
  return null;
}
