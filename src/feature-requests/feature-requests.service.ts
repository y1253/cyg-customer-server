import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { FeatureRequestCustomer, Prisma } from '@prisma/client';
import { answerHtml } from '../mail/answer-html';
import { CustomerMessenger } from '../messaging/customer-messenger.service';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulesService } from '../schedules/schedules.service';
import {
  cleanSummary,
  doneTarget,
  featureDoneText,
  mayAddRequest,
  TYPED_PER_DAY,
  type FeatureType,
} from './feature-requests.store';
import { RequestFilerService } from './request-filer.service';
import { QUEUED_STATUSES } from './request-queue.util';

export interface FeatureRequestView {
  id: number;
  summary: string;
  /** What THIS customer asked, in their own words. */
  request: string;
  status: string;
  /** 2026-12-09: BUG | FEATURE */
  type: string;
  staffNote: string | null;
  /** How THEY asked. */
  channel: string;
  book: string | null;
  /** Submitted (by them). */
  createdAt: string;
  updatedAt: string;
  viewedAt: string | null;
  plannedAt: string | null;
  declinedAt: string | null;
  doneAt: string | null;
  /** step8: how many people asked for it (them included). */
  people: number;
  /** step8: its place in line (1 = next), null when it is not queued (done / declined). */
  queuePosition: number | null;
  /** step8: how many requests are in line. */
  queueTotal: number;
  /**
   * The AI is still writing it up: a card for a screen recording being processed (its
   * requests are filed once the AI has listened to it). Customers never get the video.
   */
  writing: boolean;
}

const BATCH = 20;
const iso = (d: Date | null) => d?.toISOString() ?? null;

const LINK_INCLUDE = {
  featureRequest: {
    include: {
      _count: { select: { customers: true } },
      queue: { where: { deletedAt: null }, select: { position: true } },
    },
  },
} as const satisfies Prisma.FeatureRequestCustomerInclude;

type LinkRow = Prisma.FeatureRequestCustomerGetPayload<{
  include: typeof LINK_INCLUDE;
}>;

function toView(
  l: LinkRow,
  book: string | null,
  queueTotal: number,
): FeatureRequestView {
  const r = l.featureRequest;
  return {
    id: r.id,
    summary: r.summary,
    request: l.request,
    status: r.status,
    type: r.type,
    staffNote: r.staffNote,
    channel: l.channel,
    book,
    createdAt: l.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    viewedAt: iso(r.viewedAt),
    plannedAt: iso(r.plannedAt),
    declinedAt: iso(r.declinedAt),
    doneAt: iso(r.doneAt),
    people: r._count.customers,
    queuePosition: r.queue[0]?.position || null,
    queueTotal,
    writing: false,
  };
}

/** A recording still being turned into requests. */
function writingView(s: {
  id: number;
  startedAt: Date;
  updatedAt: Date;
}): FeatureRequestView {
  return {
    id: -s.id,
    summary: 'Screen recording',
    request: '',
    status: 'OPEN',
    type: 'BUG',
    staffNote: null,
    channel: 'RECORD',
    book: null,
    createdAt: s.startedAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    viewedAt: null,
    plannedAt: null,
    declinedAt: null,
    doneAt: null,
    people: 1,
    queuePosition: null,
    queueTotal: 0,
    writing: true,
  };
}

/**
 * step12e: the customer's "Building together" list, and the message that tells them a request
 * was built. Staff mark it DONE in the internal app; this server's cron sends the message
 * (the internal API has no customer messaging), once per person who asked — each link's
 * `notifiedAt` is claimed first. step8 (2026-12-10): a request is shared by everyone who asked.
 */
@Injectable()
export class FeatureRequestsService {
  private readonly logger = new Logger(FeatureRequestsService.name);
  private ticking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly messenger: CustomerMessenger,
    private readonly schedules: SchedulesService,
    private readonly filer: RequestFilerService,
  ) {}

  async listForCustomer(customerId: number): Promise<FeatureRequestView[]> {
    const [links, queueTotal, recording] = await Promise.all([
      this.prisma.featureRequestCustomer.findMany({
        where: { customerId },
        orderBy: { id: 'desc' },
        take: 200,
        include: LINK_INCLUDE,
      }),
      this.prisma.requestQueue.count({
        where: {
          deletedAt: null,
          featureRequest: { status: { in: [...QUEUED_STATUSES] } },
        },
      }),
      this.prisma.liveSession.findMany({
        where: { customerId, mode: 'RECORD', status: 'PROCESSING' },
        select: { id: true, startedAt: true, updatedAt: true },
      }),
    ]);
    const bookIds = [
      ...new Set(
        links.map((r) => r.bookId).filter((id): id is number => id !== null),
      ),
    ];
    const books = bookIds.length
      ? await this.prisma.book.findMany({
          where: { id: { in: bookIds }, customerId },
          select: { id: true, name: true },
        })
      : [];
    const bookName = new Map(books.map((b) => [b.id, b.name]));
    return [
      ...recording.map(writingView),
      ...links.map((l) =>
        toView(
          l,
          l.bookId !== null ? (bookName.get(l.bookId) ?? null) : null,
          queueTotal,
        ),
      ),
    ];
  }

  /** A request the customer typed on Building together or the bug button. */
  async createForCustomer(
    customerId: number,
    input: { summary: string; request?: string; type?: FeatureType },
  ): Promise<FeatureRequestView> {
    if (!(await mayAddRequest(this.prisma, customerId)))
      throw new HttpException(
        `You can send up to ${TYPED_PER_DAY} requests a day. Please try again tomorrow.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    const summary = cleanSummary(input.summary);
    const filed = await this.filer.file({
      scope: { customerId, bookId: null, companyId: null },
      channel: 'FORM',
      conversationId: null,
      messageId: null,
      type: input.type ?? 'FEATURE',
      summary,
      request: input.request?.trim() || summary,
    });
    const view = (await this.listForCustomer(customerId)).find(
      (v) => v.id === filed.id,
    );
    if (!view) throw new Error(`request #${filed.id} was not saved`);
    return view;
  }

  // ---- the "it's available now" message, to each person who asked ---------------------

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const due = await this.prisma.featureRequestCustomer.findMany({
        where: {
          notifiedAt: null,
          notifyError: null,
          featureRequest: { status: 'DONE' },
        },
        orderBy: { id: 'asc' },
        take: BATCH,
        include: {
          featureRequest: { select: { summary: true, staffNote: true } },
        },
      });
      for (const l of due) {
        // Claimed first, so two ticks (or a restart mid-send) never message twice.
        const claimed = await this.prisma.featureRequestCustomer.updateMany({
          where: {
            id: l.id,
            notifiedAt: null,
            featureRequest: { status: 'DONE' },
          },
          data: { notifiedAt: new Date() },
        });
        if (!claimed.count) continue;
        const error = await this.notify(l).catch((err: unknown) =>
          err instanceof Error ? err.message : String(err),
        );
        const tag = `feature request #${l.featureRequestId} (customer ${l.customerId})`;
        if (error) {
          this.logger.warn(`${tag} not sent: ${error}`);
          await this.prisma.featureRequestCustomer.update({
            where: { id: l.id },
            data: { notifyError: error.slice(0, 512) },
          });
        } else {
          this.logger.log(`${tag}: customer told it is done`);
        }
      }
    } catch (err) {
      this.logger.error(
        `feature request tick failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.ticking = false;
    }
  }

  /** null = sent, else why not. */
  private async notify(
    l: FeatureRequestCustomer & {
      featureRequest: { summary: string; staffNote: string | null };
    },
  ): Promise<string | null> {
    const customer = await this.prisma.customer.findFirst({
      where: { id: l.customerId, deletedAt: null },
      select: { id: true },
    });
    if (!customer) return 'The customer account no longer exists.';
    const conversation = l.conversationId
      ? await this.prisma.aiConversation.findUnique({
          where: { id: l.conversationId },
          select: { channel: true, peer: true },
        })
      : null;
    const target = doneTarget(
      {
        channel: conversation?.channel ?? 'BOT',
        peer: conversation?.peer ?? null,
      },
      this.messenger.smsConfigured,
      await this.schedules.delivery(l.customerId, true),
    );
    if (!target) return 'No email address or phone number to send to.';
    const text = featureDoneText(
      l.featureRequest.summary,
      l.featureRequest.staffNote,
    );
    if (target.channel === 'SMS') {
      const outcome = await this.messenger.send({
        channel: 'SMS',
        to: target.to,
        body: text,
        meta: {
          customerId: l.customerId,
          bookId: l.bookId,
          companyId: l.companyId,
          purpose: 'FEATURE_DONE',
        },
      });
      if (outcome !== 'sent') return `The text was not sent (${outcome}).`;
      // Saved in that phone's chat, so a reply has context.
      if (l.bookId !== null) {
        await this.schedules.logText(
          {
            customerId: l.customerId,
            bookId: l.bookId,
            companyId: l.companyId,
          },
          target.to,
          text,
        );
      }
      return null;
    }
    return this.schedules.email(target.to, {
      subject: 'What you asked for is now available',
      text,
      html: answerHtml(text),
      attachments: [],
    });
  }
}
