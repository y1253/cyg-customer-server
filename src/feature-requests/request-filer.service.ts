import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OpenAiClient } from '../ai/openai.client';
import { withAiUsage } from '../ai/ai-usage.context';
import { changeFeed } from '../assistant/change-feed';
import { PrismaService } from '../prisma/prisma.service';
import {
  cleanSummary,
  DEDUPE_MS,
  REQUEST_MAX,
  type FeatureType,
} from './feature-requests.store';
import {
  GENERAL_SCHEMA,
  GENERAL_SYSTEM,
  generalPrompt,
  MATCH_CANDIDATES,
  MATCH_SCHEMA,
  MATCH_SYSTEM,
  matchPrompt,
  parseGeneral,
  parseMatch,
  type MatchCandidate,
} from './request-match.util';
import { RequestQueueService } from './request-queue.service';
import { QUEUED_STATUSES } from './request-queue.util';

/** Who asked, from which book (none for a typed request). */
export interface RequestScope {
  customerId: number;
  bookId: number | null;
  companyId: number | null;
}

export interface FileRequestInput {
  scope: RequestScope;
  /** BOT | SMS | WHATSAPP | EMAIL | VOICE | FORM | LIVE | RECORD */
  channel: string;
  conversationId: number | null;
  messageId: number | null;
  type: FeatureType;
  summary: string;
  request: string;
  /** The piece of a live session / recording that shows it (cut later by the live module). */
  video?: { liveSessionId: number; startSec: number; endSec: number | null };
}

export interface FiledRequest {
  id: number;
  summary: string;
  /** It was already asked for (by someone else, or by them before) — they joined it. */
  joined: boolean;
  /** The `RequestVideo` row made for `input.video`. */
  videoId: number | null;
}

/**
 * step8 (2026-12-10): the ONE way a request is filed — the assistant's and the live agent's
 * `request_feature`, a typed request, a screen recording. A request the AI finds to be the
 * same as an open one (same type) gets this customer LINKED instead of a new row; a new one
 * joins the queue. Matching never fails the filing: an AI problem = a new request.
 */
@Injectable()
export class RequestFilerService {
  private readonly logger = new Logger(RequestFilerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly openai: OpenAiClient,
    private readonly config: ConfigService,
    private readonly queue: RequestQueueService,
  ) {}

  async file(input: FileRequestInput, now = new Date()): Promise<FiledRequest> {
    const request = (input.request.trim() || input.summary.trim()).slice(
      0,
      REQUEST_MAX,
    );
    const summary = cleanSummary(input.summary) || cleanSummary(request);
    const customerId = input.scope.customerId;

    // The agent may call the tool again while the customer explains more.
    let existing =
      input.conversationId !== null && !input.video
        ? await this.prisma.featureRequestCustomer.findFirst({
            where: {
              customerId,
              conversationId: input.conversationId,
              createdAt: { gte: new Date(now.getTime() - DEDUPE_MS) },
              featureRequest: { status: 'OPEN' },
            },
            orderBy: { id: 'desc' },
            select: { featureRequestId: true },
          })
        : null;
    let id = existing?.featureRequestId ?? null;
    const recent = id !== null;
    if (id === null)
      id = await this.findSame(input.scope, input.type, { summary, request });

    let joined = false;
    if (id !== null) {
      joined = true;
      existing = await this.prisma.featureRequestCustomer.findUnique({
        where: {
          featureRequestId_customerId: { featureRequestId: id, customerId },
        },
        select: { featureRequestId: true },
      });
      if (!existing)
        await this.prisma.featureRequestCustomer
          .create({
            data: {
              ...this.link(id, input, request),
              // Told only about the NEXT change, not the status they joined at.
              notifiedStatus: await this.statusOf(id),
              // step8 (2026-12-20): told only about comments written after they joined.
              notifiedCommentId: await this.newestCommentId(id),
            },
          })
          .catch((err: unknown) => {
            // Two filings at once: the other one linked them.
            if ((err as { code?: string }).code !== 'P2002') throw err;
          });
    } else {
      // The shared text is the AI's general wording; their own words go on their link.
      const general = await this.generalize(input.scope, input.type, {
        summary,
        request,
      });
      const row = await this.prisma.featureRequest.create({
        data: {
          type: input.type,
          request: general
            ? general.request.slice(0, REQUEST_MAX)
            : request,
          summary: (general && cleanSummary(general.summary)) || summary,
          customers: {
            create: {
              ...this.linkData(input, request),
              notifiedStatus: 'OPEN',
            },
          },
        },
        select: { id: true },
      });
      id = row.id;
      await this.queue.enqueue(id, input.type);
    }

    const video = input.video
      ? await this.prisma.requestVideo.create({
          data: {
            featureRequestId: id,
            liveSessionId: input.video.liveSessionId,
            customerId,
            startSec: Math.max(0, Math.round(input.video.startSec)),
            endSec:
              input.video.endSec === null ? null : Math.round(input.video.endSec),
          },
          select: { id: true },
        })
      : null;

    const saved = await this.prisma.featureRequest.findUniqueOrThrow({
      where: { id },
      select: { summary: true, customers: { select: { customerId: true } } },
    });
    if (!recent) await this.queue.recompute();
    // Everyone's place in line may have moved; their pages refresh.
    for (const c of saved.customers) changeFeed.bump(c.customerId);
    changeFeed.bump(customerId);
    if (joined && !recent)
      this.logger.log(
        `customer ${customerId} joined request #${id} (${saved.customers.length} people)`,
      );
    return {
      id,
      summary: saved.summary,
      joined: joined && !recent,
      videoId: video?.id ?? null,
    };
  }

  /** An open request of the same type the AI says is the same ask, or null. */
  private async findSame(
    scope: RequestScope,
    type: FeatureType,
    incoming: { summary: string; request: string },
  ): Promise<number | null> {
    if (!this.openai.configured) return null;
    const candidates: MatchCandidate[] =
      await this.prisma.featureRequest.findMany({
        where: { type, status: { in: [...QUEUED_STATUSES] } },
        orderBy: { id: 'desc' },
        take: MATCH_CANDIDATES,
        select: { id: true, summary: true, request: true },
      });
    if (!candidates.length) return null;
    try {
      const raw = await this.ask(
        scope,
        MATCH_SYSTEM,
        matchPrompt(type, incoming, candidates),
        MATCH_SCHEMA,
      );
      return parseMatch(raw, candidates);
    } catch (err) {
      this.logger.warn(
        `request not compared: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /** A new request's shared title + text, written general by the AI, or null (their words). */
  private async generalize(
    scope: RequestScope,
    type: FeatureType,
    incoming: { summary: string; request: string },
  ): Promise<{ summary: string; request: string } | null> {
    if (!this.openai.configured) return null;
    try {
      const raw = await this.ask(
        scope,
        GENERAL_SYSTEM,
        generalPrompt(type, incoming),
        GENERAL_SCHEMA,
      );
      return parseGeneral(raw);
    } catch (err) {
      this.logger.warn(
        `request not generalized: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private ask(
    scope: RequestScope,
    system: string,
    user: string,
    schema: { name: string; schema: object },
  ): Promise<string> {
    const model =
      this.config.get<string>('OPENAI_ASSISTANT_MODEL')?.trim() || 'gpt-4.1';
    return withAiUsage(
      {
        customerId: scope.customerId,
        bookId: scope.bookId,
        companyId: scope.companyId,
        feature: 'REQUESTS',
      },
      () =>
        this.openai.chat({
          model,
          system,
          user,
          jsonSchema: {
            name: schema.name,
            schema: schema.schema as unknown as Record<string, unknown>,
          },
          temperature: 0,
          timeoutMs: 45_000,
        }),
    );
  }

  private linkData(input: FileRequestInput, request: string) {
    return {
      customerId: input.scope.customerId,
      bookId: input.scope.bookId,
      companyId: input.scope.companyId,
      conversationId: input.conversationId,
      messageId: input.messageId,
      channel: input.channel.slice(0, 12),
      request,
    };
  }

  private async statusOf(featureRequestId: number): Promise<string> {
    const r = await this.prisma.featureRequest.findUnique({
      where: { id: featureRequestId },
      select: { status: true },
    });
    return r?.status ?? 'OPEN';
  }

  /** The request's newest live comment (null = none) — what a person joining it has "seen". */
  private async newestCommentId(featureRequestId: number): Promise<number | null> {
    const c = await this.prisma.featureRequestComment.findFirst({
      where: { featureRequestId, deletedAt: null },
      orderBy: { id: 'desc' },
      select: { id: true },
    });
    return c?.id ?? null;
  }

  private link(featureRequestId: number, input: FileRequestInput, request: string) {
    return { featureRequestId, ...this.linkData(input, request) };
  }
}
