import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { answerHtml } from '../mail/answer-html';
import { changeFeed } from '../assistant/change-feed';
import { CustomerMessenger } from '../messaging/customer-messenger.service';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulesService } from '../schedules/schedules.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import {
  cleanSummary,
  featureStatusSubject,
  featureStatusText,
  mayAddRequest,
  MESSAGE_STATUSES,
  statusTarget,
  TYPED_PER_DAY,
  type FeatureType,
} from './feature-requests.store';
import { RequestFilerService } from './request-filer.service';
import { RequestQueueService } from './request-queue.service';
import { QUEUED_STATUSES } from './request-queue.util';
import { parseRange } from './video-range';

/** 2026-12-12: one of THIS customer's own video pieces of a request (never anyone else's). */
export interface RequestVideoView {
  id: number;
  /** PROCESSING | DONE | FAILED */
  status: string;
}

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
   * requests are filed once the AI has listened to it).
   */
  writing: boolean;
  /** 2026-12-12: their own recordings of it (screen recording / live session pieces). */
  videos: RequestVideoView[];
}

const BATCH = 20;
const VIDEO_LINK_TTL = '30m';
const VIDEO_TOKEN_TYPE = 'request-video';
const iso = (d: Date | null) => d?.toISOString() ?? null;

const LINK_INCLUDE = {
  featureRequest: {
    include: {
      _count: { select: { customers: true } },
      queue: { where: { deletedAt: null }, select: { position: true } },
    },
  },
} as const satisfies Prisma.FeatureRequestCustomerInclude;

const NOTIFY_INCLUDE = {
  featureRequest: { select: { summary: true, staffNote: true } },
} as const satisfies Prisma.FeatureRequestCustomerInclude;

/**
 * 2026-12-12: the R2 objects a deleted request's pieces leave behind — a piece cut for it,
 * never a session's whole video (a one-request session's piece reuses that key; staff keep it).
 */
export function removablePieceKeys(
  pieces: {
    videoKey: string | null;
    liveSession: { videoKey: string | null };
  }[],
): string[] {
  return pieces
    .filter((p) => p.videoKey && p.videoKey !== p.liveSession.videoKey)
    .map((p) => p.videoKey as string);
}

type LinkRow = Prisma.FeatureRequestCustomerGetPayload<{
  include: typeof LINK_INCLUDE;
}>;

function toView(
  l: LinkRow,
  book: string | null,
  queueTotal: number,
  videos: RequestVideoView[],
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
    videos,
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
    videos: [],
  };
}

/**
 * step12e: the customer's "Building together" list, and the message that tells them a request
 * was built (2026-12-12: a message on EVERY status change; they can delete their own and
 * watch their own videos). Staff mark it DONE in the internal app; this server's cron sends the message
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
    private readonly queue: RequestQueueService,
    private readonly storage: ObjectStorageService,
    private readonly jwt: JwtService,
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
    // Only THEIR pieces — the others who asked recorded their own screens.
    const videos = links.length
      ? await this.prisma.requestVideo.findMany({
          where: {
            customerId,
            featureRequestId: { in: links.map((l) => l.featureRequestId) },
          },
          orderBy: { id: 'asc' },
          select: { id: true, featureRequestId: true, status: true },
        })
      : [];
    const videosOf = new Map<number, RequestVideoView[]>();
    for (const v of videos) {
      const list = videosOf.get(v.featureRequestId) ?? [];
      list.push({ id: v.id, status: v.status });
      videosOf.set(v.featureRequestId, list);
    }
    return [
      ...recording.map(writingView),
      ...links.map((l) =>
        toView(
          l,
          l.bookId !== null ? (bookName.get(l.bookId) ?? null) : null,
          queueTotal,
          videosOf.get(l.featureRequestId) ?? [],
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

  /**
   * 2026-12-12: the customer deletes their request. The only one who asked → the request
   * goes (its links, video rows and queue row cascade; its own cut pieces leave R2 — a
   * session's whole video stays for staff). Others asked too → only THEIR link goes; their
   * video piece stays for staff, and when theirs were the request's words, the next
   * person's words take over.
   */
  async removeForCustomer(
    customerId: number,
    id: number,
  ): Promise<{ deleted: 'REQUEST' | 'LINK' }> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const links = await tx.featureRequestCustomer.findMany({
        where: { featureRequestId: id },
        orderBy: { id: 'asc' },
        select: { id: true, customerId: true, request: true },
      });
      const mine = links.find((l) => l.customerId === customerId);
      if (!mine) throw new NotFoundException('Request not found');
      const others = links.filter((l) => l !== mine);
      if (!others.length) {
        const pieces = await tx.requestVideo.findMany({
          where: { featureRequestId: id, videoKey: { not: null } },
          select: {
            videoKey: true,
            liveSession: { select: { videoKey: true } },
          },
        });
        await tx.featureRequest.delete({ where: { id } });
        return {
          deleted: 'REQUEST' as const,
          others: [] as number[],
          keys: removablePieceKeys(pieces),
        };
      }
      await tx.featureRequestCustomer.delete({ where: { id: mine.id } });
      if (links[0] === mine)
        await tx.featureRequest.update({
          where: { id },
          data: { request: others[0].request },
        });
      return {
        deleted: 'LINK' as const,
        others: others.map((o) => o.customerId),
        keys: [] as string[],
      };
    });
    for (const key of outcome.keys)
      await this.storage
        .delete(key)
        .catch((err: unknown) =>
          this.logger.warn(
            `request #${id}: video ${key} not removed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
    // One person fewer moves it in line, and everyone's place may change.
    await this.queue.recompute();
    changeFeed.bump(customerId);
    for (const c of outcome.others) changeFeed.bump(c);
    this.logger.log(
      outcome.deleted === 'REQUEST'
        ? `customer ${customerId} deleted request #${id}`
        : `customer ${customerId} left request #${id} (${outcome.others.length} still on it)`,
    );
    return { deleted: outcome.deleted };
  }

  // ---- their own videos (2026-12-12) ---------------------------------------------------

  /** The R2 key of one of THIS customer's video pieces, ready to play. */
  private async videoKeyOf(
    customerId: number,
    videoId: number,
  ): Promise<string> {
    const row = await this.prisma.requestVideo.findFirst({
      where: { id: videoId, customerId, status: 'DONE' },
      select: { videoKey: true },
    });
    if (!row?.videoKey)
      throw new NotFoundException('This video is not available');
    return row.videoKey;
  }

  /** A 30-minute URL that plays the video (a `<video>` tag sends no Authorization header). */
  async videoLink(
    customerId: number,
    videoId: number,
  ): Promise<{ url: string }> {
    await this.videoKeyOf(customerId, videoId);
    const t = this.jwt.sign(
      { typ: VIDEO_TOKEN_TYPE, sub: customerId, v: videoId },
      { expiresIn: VIDEO_LINK_TTL },
    );
    return {
      url: `/api/feature-requests/videos/${videoId}?t=${encodeURIComponent(t)}`,
    };
  }

  /** Streams the video a `videoLink` token opens, with byte ranges (seeking). */
  async streamVideo(
    videoId: number,
    token: string,
    range: string | undefined,
    res: Response,
  ): Promise<void> {
    let claims: { typ?: string; sub?: number; v?: number };
    try {
      claims = this.jwt.verify(token);
    } catch {
      throw new NotFoundException('This link has expired');
    }
    if (
      claims.typ !== VIDEO_TOKEN_TYPE ||
      typeof claims.sub !== 'number' ||
      claims.v !== videoId
    )
      throw new NotFoundException('This link is not valid');
    const key = await this.videoKeyOf(claims.sub, videoId);
    const head = await this.storage.head(key);
    if (!head) throw new NotFoundException('The video is gone');
    const r = parseRange(range, head.size);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    if (r === 'invalid') {
      res.status(416).setHeader('Content-Range', `bytes */${head.size}`);
      res.end();
      return;
    }
    if (r) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${r.start}-${r.end}/${head.size}`);
      res.setHeader('Content-Length', String(r.end - r.start + 1));
    } else {
      res.setHeader('Content-Length', String(head.size));
    }
    const body = await this.storage.getStream(key, r ?? undefined);
    await new Promise<void>((resolve) => {
      body.on('error', () => {
        res.destroy();
        resolve();
      });
      res.on('close', () => {
        body.destroy();
        resolve();
      });
      body.pipe(res);
    });
  }

  // ---- a message on every status change, to each person who asked ---------------------

  /**
   * 2026-12-12: each link whose request moved past what that person was last told
   * (`notifiedStatus`) gets ONE message — the status it is at now (two changes within a
   * minute = one message). Staff changing the status clears `notifyError`, so it retries.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      // Prisma cannot compare a column with the related row's, so the ids come raw.
      const due = await this.prisma.$queryRaw<
        { id: number; status: string; notifiedStatus: string | null }[]
      >`SELECT frc.id, fr.status, frc.notifiedStatus
          FROM FeatureRequestCustomer frc
          JOIN FeatureRequest fr ON fr.id = frc.featureRequestId
         WHERE fr.status IN (${Prisma.join([...MESSAGE_STATUSES])})
           AND (frc.notifiedStatus IS NULL OR frc.notifiedStatus <> fr.status)
           AND frc.notifyError IS NULL
         ORDER BY frc.id ASC
         LIMIT ${BATCH}`;
      for (const d of due) {
        // Claimed first, so two ticks (or a restart mid-send) never message twice.
        const claimed = await this.prisma.featureRequestCustomer.updateMany({
          where: {
            id: d.id,
            notifiedStatus: d.notifiedStatus,
            featureRequest: { status: d.status },
          },
          data: { notifiedStatus: d.status, notifiedAt: new Date() },
        });
        if (!claimed.count) continue;
        const l = await this.prisma.featureRequestCustomer.findUniqueOrThrow({
          where: { id: d.id },
          include: NOTIFY_INCLUDE,
        });
        const error = await this.notify(l, d.status).catch((err: unknown) =>
          err instanceof Error ? err.message : String(err),
        );
        const tag = `feature request #${l.featureRequestId} (customer ${l.customerId}, ${d.status})`;
        if (error) {
          this.logger.warn(`${tag} not sent: ${error}`);
          await this.prisma.featureRequestCustomer.update({
            where: { id: l.id },
            data: { notifyError: error.slice(0, 512) },
          });
        } else {
          this.logger.log(`${tag}: customer told`);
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
    l: Prisma.FeatureRequestCustomerGetPayload<{
      include: typeof NOTIFY_INCLUDE;
    }>,
    status: string,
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
    const target = statusTarget(
      {
        channel: conversation?.channel ?? 'BOT',
        peer: conversation?.peer ?? null,
      },
      this.messenger.smsConfigured,
      await this.schedules.delivery(l.customerId, true),
    );
    if (!target) return 'No email address or phone number to send to.';
    const text = featureStatusText(
      status,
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
      subject: featureStatusSubject(status),
      text,
      html: answerHtml(text),
      attachments: [],
    });
  }
}
