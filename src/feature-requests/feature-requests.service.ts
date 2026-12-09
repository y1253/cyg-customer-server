import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { FeatureRequest } from '@prisma/client';
import type { Response } from 'express';
import { answerHtml } from '../mail/answer-html';
import { CustomerMessenger } from '../messaging/customer-messenger.service';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulesService } from '../schedules/schedules.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import {
  doneTarget,
  featureDoneText,
  saveTypedRequest,
  TYPED_PER_DAY,
  type FeatureType,
} from './feature-requests.store';
import { parseRange } from './video-range';

export interface FeatureRequestView {
  id: number;
  summary: string;
  request: string;
  status: string;
  /** 2026-12-09: BUG | FEATURE */
  type: string;
  staffNote: string | null;
  channel: string;
  book: string | null;
  /** Submitted. */
  createdAt: string;
  updatedAt: string;
  viewedAt: string | null;
  plannedAt: string | null;
  declinedAt: string | null;
  doneAt: string | null;
  /** The screen recording / live session video: ACTIVE | PROCESSING | DONE | FAILED. */
  video: { status: string; hasVideo: boolean } | null;
}

const BATCH = 20;
/** How long a link to a request's video plays (the player asks again after). */
const VIDEO_LINK_TTL = '30m';
const VIDEO_TOKEN_TYPE = 'request-video';

type Video = { status: string; videoKey: string | null } | null;

function toView(
  r: FeatureRequest,
  book: string | null,
  video: Video = null,
): FeatureRequestView {
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return {
    id: r.id,
    summary: r.summary,
    request: r.request,
    status: r.status,
    type: r.type,
    staffNote: r.staffNote,
    channel: r.channel,
    book,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    viewedAt: iso(r.viewedAt),
    plannedAt: iso(r.plannedAt),
    declinedAt: iso(r.declinedAt),
    doneAt: iso(r.doneAt),
    video: video ? { status: video.status, hasVideo: !!video.videoKey } : null,
  };
}

/**
 * step12e: the customer's "My requests" list, and the message that tells them a request
 * was built. Staff mark it DONE in the internal app; this server's cron sends the message
 * (the internal API has no customer messaging), once — `notifiedAt` is claimed first.
 */
@Injectable()
export class FeatureRequestsService {
  private readonly logger = new Logger(FeatureRequestsService.name);
  private ticking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly messenger: CustomerMessenger,
    private readonly schedules: SchedulesService,
    private readonly storage: ObjectStorageService,
    private readonly jwt: JwtService,
  ) {}

  async listForCustomer(customerId: number): Promise<FeatureRequestView[]> {
    const rows = await this.prisma.featureRequest.findMany({
      where: { customerId },
      orderBy: { id: 'desc' },
      take: 200,
      include: { liveSession: { select: { status: true, videoKey: true } } },
    });
    const bookIds = [
      ...new Set(
        rows.map((r) => r.bookId).filter((id): id is number => id !== null),
      ),
    ];
    const books = bookIds.length
      ? await this.prisma.book.findMany({
          where: { id: { in: bookIds }, customerId },
          select: { id: true, name: true },
        })
      : [];
    const bookName = new Map(books.map((b) => [b.id, b.name]));
    return rows.map((r) =>
      toView(
        r,
        r.bookId !== null ? (bookName.get(r.bookId) ?? null) : null,
        r.liveSession,
      ),
    );
  }

  /** A request the customer typed on the My requests page or the bug button. */
  async createForCustomer(
    customerId: number,
    input: { summary: string; request?: string; type?: FeatureType },
  ): Promise<FeatureRequestView> {
    const row = await saveTypedRequest(this.prisma, customerId, input);
    if (!row)
      throw new HttpException(
        `You can send up to ${TYPED_PER_DAY} requests a day. Please try again tomorrow.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    return toView(row, null);
  }

  // ---- the video of a request (2026-12-09) ---------------------------------------------

  /** The R2 key of one of the customer's own requests' video, else 404. */
  private async videoKeyOf(customerId: number, id: number): Promise<string> {
    const row = await this.prisma.liveSession.findFirst({
      where: { featureRequestId: id, customerId },
      select: { videoKey: true },
    });
    if (!row?.videoKey)
      throw new NotFoundException('This request has no video');
    return row.videoKey;
  }

  /**
   * A short-lived URL a `<video>` can play (it cannot send the Authorization header):
   * `/api/feature-requests/:id/video?t=<jwt typ request-video>`.
   */
  async videoLink(customerId: number, id: number): Promise<{ url: string }> {
    await this.videoKeyOf(customerId, id);
    const t = this.jwt.sign(
      { typ: VIDEO_TOKEN_TYPE, sub: customerId, i: id },
      { expiresIn: VIDEO_LINK_TTL },
    );
    return {
      url: `/api/feature-requests/${id}/video?t=${encodeURIComponent(t)}`,
    };
  }

  /** Streams the video a `videoLink` token opens, with byte ranges (seeking). */
  async streamVideo(
    id: number,
    token: string,
    range: string | undefined,
    res: Response,
  ): Promise<void> {
    let claims: { typ?: string; sub?: number; i?: number };
    try {
      claims = this.jwt.verify(token);
    } catch {
      throw new NotFoundException('This link has expired');
    }
    if (
      claims.typ !== VIDEO_TOKEN_TYPE ||
      typeof claims.sub !== 'number' ||
      claims.i !== id
    )
      throw new NotFoundException('This link is not valid');
    const key = await this.videoKeyOf(claims.sub, id);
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

  // ---- the "it's available now" message ----------------------------------------------

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const due = await this.prisma.featureRequest.findMany({
        where: { status: 'DONE', notifiedAt: null, notifyError: null },
        orderBy: { id: 'asc' },
        take: BATCH,
      });
      for (const r of due) {
        // Claimed first, so two ticks (or a restart mid-send) never message twice.
        const claimed = await this.prisma.featureRequest.updateMany({
          where: { id: r.id, status: 'DONE', notifiedAt: null },
          data: { notifiedAt: new Date() },
        });
        if (!claimed.count) continue;
        const error = await this.notify(r).catch((err: unknown) =>
          err instanceof Error ? err.message : String(err),
        );
        if (error) {
          this.logger.warn(`feature request #${r.id} not sent: ${error}`);
          await this.prisma.featureRequest.update({
            where: { id: r.id },
            data: { notifyError: error.slice(0, 512) },
          });
        } else {
          this.logger.log(`feature request #${r.id}: customer told it is done`);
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
  private async notify(r: FeatureRequest): Promise<string | null> {
    const customer = await this.prisma.customer.findFirst({
      where: { id: r.customerId, deletedAt: null },
      select: { id: true },
    });
    if (!customer) return 'The customer account no longer exists.';
    const conversation = r.conversationId
      ? await this.prisma.aiConversation.findUnique({
          where: { id: r.conversationId },
          select: { channel: true, peer: true },
        })
      : null;
    const target = doneTarget(
      {
        channel: conversation?.channel ?? 'BOT',
        peer: conversation?.peer ?? null,
      },
      this.messenger.smsConfigured,
      await this.schedules.delivery(r.customerId, true),
    );
    if (!target) return 'No email address or phone number to send to.';
    const text = featureDoneText(r.summary, r.staffNote);
    if (target.channel === 'SMS') {
      const outcome = await this.messenger.send({
        channel: 'SMS',
        to: target.to,
        body: text,
        meta: {
          customerId: r.customerId,
          bookId: r.bookId,
          companyId: r.companyId,
          purpose: 'FEATURE_DONE',
        },
      });
      if (outcome !== 'sent') return `The text was not sent (${outcome}).`;
      // Saved in that phone's chat, so a reply has context.
      if (r.bookId !== null) {
        await this.schedules.logText(
          {
            customerId: r.customerId,
            bookId: r.bookId,
            companyId: r.companyId,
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
