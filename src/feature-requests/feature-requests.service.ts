import { unlink } from 'fs/promises';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { answerHtml } from '../mail/answer-html';
import { changeFeed } from '../assistant/change-feed';
import { ensureDefaultBook } from '../bookkeeping/books';
import { CustomerMessenger } from '../messaging/customer-messenger.service';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulesService } from '../schedules/schedules.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { VoiceCallsService } from '../voice/voice-calls.service';
import { spokenScript } from '../voice/voice.util';
import {
  cleanSummary,
  defaultContactMethod,
  FEATURE_CHAT_SUBJECT,
  FEATURE_COMMENT_SUBJECT,
  featureChatText,
  featureCommentText,
  featureStatusSubject,
  featureStatusText,
  mayAddRequest,
  MESSAGE_STATUSES,
  requestLink,
  statusTargets,
  requestsPerDay,
  type FeatureType,
  type RequestContactMethod,
  type StatusTarget,
} from './feature-requests.store';
import { RequestFilerService } from './request-filer.service';
import { RequestQueueService } from './request-queue.service';
import {
  cleanFilename,
  MAX_FILES_PER_LINK,
  REFUSED_FILE_TEXT,
  requestFileKey,
  requestFileType,
} from './request-attachments';
import { parseRange } from './video-range';

/** A file a customer uploaded with a request (multer's disk-staged file). */
export interface StagedRequestFile {
  path: string;
  originalname: string;
  size: number;
}

/** 2026-12-13: one of THIS customer's files on a request. */
export interface RequestAttachmentView {
  id: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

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
  /** step8 (2026-12-20, request #36): the team's comments, oldest first. */
  comments: { id: number; text: string; createdAt: string }[];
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
  /**
   * step8: its place in line (1 = next), null when it is not queued (done / declined).
   * 2026-12-13: never how many are in line — a customer sees only their own place.
   */
  queuePosition: number | null;
  /** 2026-12-13: how THEY chose to hear about this request; null = their account's choice. */
  contactMethod: RequestContactMethod | null;
  /** 2026-12-13: what their account's choice is now (what null means). */
  defaultContact: RequestContactMethod;
  /**
   * The AI is still writing it up: a card for a screen recording being processed (its
   * requests are filed once the AI has listened to it).
   */
  writing: boolean;
  /** 2026-12-12: their own recordings of it (screen recording / live session pieces). */
  videos: RequestVideoView[];
  /** 2026-12-13: the files THEY attached to it (never anyone else's). */
  attachments: RequestAttachmentView[];
  /** step11 (2026-12-28): their private chat with the team — messages, the team's unread ones. */
  chatCount: number;
  chatUnread: number;
}

/** step11 (2026-12-28): one message of a customer's private chat on a request. */
export interface RequestChatMessageView {
  id: number;
  /** IN = they wrote, OUT = the team. */
  direction: 'IN' | 'OUT';
  text: string;
  createdAt: string;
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
      comments: {
        where: { deletedAt: null },
        orderBy: { id: 'asc' },
        select: { id: true, text: true, createdAt: true },
      },
    },
  },
  attachments: {
    orderBy: { id: 'asc' },
    select: { id: true, filename: true, mimeType: true, sizeBytes: true },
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

type NotifyLink = Prisma.FeatureRequestCustomerGetPayload<{
  include: typeof NOTIFY_INCLUDE;
}>;

/** A stored contact method; anything else = follow the account. */
function contactOf(raw: string | null): RequestContactMethod | null {
  return raw === 'CALL' || raw === 'SMS' || raw === 'EMAIL' ? raw : null;
}

function toView(
  l: LinkRow,
  book: string | null,
  defaultContact: RequestContactMethod,
  videos: RequestVideoView[],
  chat: { count: number; unread: number } = { count: 0, unread: 0 },
): FeatureRequestView {
  const r = l.featureRequest;
  return {
    id: r.id,
    summary: r.summary,
    request: l.request,
    status: r.status,
    type: r.type,
    staffNote: r.staffNote,
    comments: r.comments.map((c) => ({
      id: c.id,
      text: c.text,
      createdAt: c.createdAt.toISOString(),
    })),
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
    contactMethod: contactOf(l.contactMethod),
    defaultContact,
    writing: false,
    videos,
    attachments: l.attachments,
    chatCount: chat.count,
    chatUnread: chat.unread,
  };
}

/** A recording still being turned into requests. */
function writingView(
  s: {
    id: number;
    startedAt: Date;
    updatedAt: Date;
  },
  defaultContact: RequestContactMethod,
): FeatureRequestView {
  return {
    id: -s.id,
    summary: 'Screen recording',
    request: '',
    status: 'OPEN',
    type: 'BUG',
    staffNote: null,
    comments: [],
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
    contactMethod: null,
    defaultContact,
    writing: true,
    videos: [],
    attachments: [],
    chatCount: 0,
    chatUnread: 0,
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
export class FeatureRequestsService implements OnModuleInit {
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
    private readonly voice: VoiceCallsService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /** step8 (2026-12-20): the link to ONE request, at the end of every update message. */
  private linkTo(requestId: number): string {
    const base =
      this.config?.get<string>('PUBLIC_BASE_URL')?.trim() ||
      'https://cygfinance.com';
    return requestLink(base, requestId);
  }

  /**
   * step8 (2026-12-20): claims the team's comments this link was not told about yet
   * (`notifiedCommentId` → the newest live one) and answers their texts, oldest first.
   * Empty = none new, or another tick claimed them.
   */
  private async claimComments(
    linkId: number,
    requestId: number,
    seen: number | null,
  ): Promise<string[]> {
    const fresh = await this.prisma.featureRequestComment.findMany({
      where: {
        featureRequestId: requestId,
        deletedAt: null,
        id: { gt: seen ?? 0 },
      },
      orderBy: { id: 'asc' },
      select: { id: true, text: true },
    });
    if (!fresh.length) return [];
    const claimed = await this.prisma.featureRequestCustomer.updateMany({
      where: { id: linkId, notifiedCommentId: seen },
      data: { notifiedCommentId: fresh[fresh.length - 1].id },
    });
    return claimed.count ? fresh.map((c) => c.text) : [];
  }

  /** 2026-12-13: a status call nobody answered is sent again by text / email. */
  onModuleInit(): void {
    this.voice.outboundMissed$.subscribe(({ callSid, purpose, status }) => {
      if (purpose !== 'REQUEST_UPDATE') return;
      void this.callMissed(callSid, status).catch((err: unknown) =>
        this.logger.error(
          `request status call ${callSid} fallback FAILED: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    });
  }

  async listForCustomer(customerId: number): Promise<FeatureRequestView[]> {
    const [links, customer, recording] = await Promise.all([
      this.prisma.featureRequestCustomer.findMany({
        where: { customerId },
        orderBy: { id: 'desc' },
        take: 200,
        include: LINK_INCLUDE,
      }),
      this.prisma.customer.findUnique({
        where: { id: customerId },
        select: { preferredContact: true },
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
    const chats = await this.chatSummaries(links.map((l) => l.id));
    const defaultContact = defaultContactMethod(
      customer?.preferredContact ?? null,
    );
    return [
      ...recording.map((s) => writingView(s, defaultContact)),
      ...links.map((l) =>
        toView(
          l,
          l.bookId !== null ? (bookName.get(l.bookId) ?? null) : null,
          defaultContact,
          videosOf.get(l.featureRequestId) ?? [],
          chats.get(l.id),
        ),
      ),
    ];
  }

  /** step11 (2026-12-28): per link, the chat's size and the team's messages not seen yet. */
  private async chatSummaries(
    linkIds: number[],
  ): Promise<Map<number, { count: number; unread: number }>> {
    const out = new Map<number, { count: number; unread: number }>();
    if (!linkIds.length) return out;
    const rows = await this.prisma.requestChat.findMany({
      where: { featureRequestCustomerId: { in: linkIds }, deletedAt: null },
      select: { featureRequestCustomerId: true, direction: true, askerReadAt: true },
    });
    for (const r of rows) {
      const s = out.get(r.featureRequestCustomerId) ?? { count: 0, unread: 0 };
      s.count += 1;
      if (r.direction === 'OUT' && !r.askerReadAt) s.unread += 1;
      out.set(r.featureRequestCustomerId, s);
    }
    return out;
  }

  private async ownLink(customerId: number, requestId: number) {
    const l = await this.prisma.featureRequestCustomer.findFirst({
      where: { customerId, featureRequestId: requestId },
      select: { id: true, featureRequestId: true },
    });
    if (!l) throw new NotFoundException('Request not found');
    return l;
  }

  /**
   * step11 (2026-12-28): their private chat with the team on a request they asked (else 404).
   * Opening it marks the team's messages seen. The team's names are never shown.
   */
  async chatForCustomer(
    customerId: number,
    requestId: number,
  ): Promise<RequestChatMessageView[]> {
    const l = await this.ownLink(customerId, requestId);
    await this.prisma.requestChat.updateMany({
      where: { featureRequestCustomerId: l.id, direction: 'OUT', askerReadAt: null },
      data: { askerReadAt: new Date() },
    });
    const rows = await this.prisma.requestChat.findMany({
      where: { featureRequestCustomerId: l.id, deletedAt: null },
      orderBy: { id: 'asc' },
      select: { id: true, direction: true, text: true, createdAt: true },
    });
    return rows.map((r) => ({
      id: r.id,
      direction: r.direction === 'OUT' ? 'OUT' : 'IN',
      text: r.text,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /** step11 (2026-12-28): the customer writes to the team. The internal API tells the admins. */
  async sendChatForCustomer(
    customerId: number,
    requestId: number,
    text: string,
  ): Promise<RequestChatMessageView[]> {
    const clean = text.trim().slice(0, 4000);
    if (!clean) throw new BadRequestException('Write a message first');
    const l = await this.ownLink(customerId, requestId);
    await this.prisma.requestChat.create({
      data: {
        featureRequestId: l.featureRequestId,
        featureRequestCustomerId: l.id,
        customerId,
        direction: 'IN',
        text: clean,
      },
    });
    return this.chatForCustomer(customerId, requestId);
  }

  /** A request the customer typed on Building together or the bug button. */
  async createForCustomer(
    customerId: number,
    input: { summary: string; request?: string; type?: FeatureType },
    files: StagedRequestFile[] = [],
  ): Promise<FeatureRequestView> {
    let filed: { id: number };
    try {
      if (!(await mayAddRequest(this.prisma, customerId)))
        throw new HttpException(
          `You can send up to ${requestsPerDay()} requests a day. Please try again tomorrow.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      checkFiles(files, 0);
      // Files first: a request filed with files that then fail to store would be half-sent.
      const stored = await this.storeFiles(customerId, files);
      try {
        const summary = cleanSummary(input.summary);
        filed = await this.filer.file({
          scope: { customerId, bookId: null, companyId: null },
          channel: 'FORM',
          conversationId: null,
          messageId: null,
          type: input.type ?? 'FEATURE',
          summary,
          request: input.request?.trim() || summary,
        });
        // A request the AI found already asked links them — their files go on THEIR link.
        if (stored.length) await this.saveOnLink(filed.id, customerId, stored);
      } catch (err) {
        await this.deleteKeys(stored.map((f) => f.storageKey));
        throw err;
      }
    } finally {
      await discardStaged(files);
    }
    const view = (await this.listForCustomer(customerId)).find(
      (v) => v.id === filed.id,
    );
    if (!view) throw new Error(`request #${filed.id} was not saved`);
    return view;
  }

  /** 2026-12-13: more files on a request they asked (their link), at most 10 in all. */
  async addAttachments(
    customerId: number,
    requestId: number,
    files: StagedRequestFile[],
  ): Promise<FeatureRequestView> {
    try {
      if (!files.length) throw new BadRequestException('Choose a file to add.');
      const link = await this.prisma.featureRequestCustomer.findUnique({
        where: {
          featureRequestId_customerId: {
            featureRequestId: requestId,
            customerId,
          },
        },
        select: { id: true, _count: { select: { attachments: true } } },
      });
      if (!link) throw new NotFoundException('Request not found');
      checkFiles(files, link._count.attachments);
      const stored = await this.storeFiles(customerId, files);
      try {
        await this.saveOnLink(requestId, customerId, stored);
      } catch (err) {
        await this.deleteKeys(stored.map((f) => f.storageKey));
        throw err;
      }
    } finally {
      await discardStaged(files);
    }
    changeFeed.bump(customerId);
    const view = (await this.listForCustomer(customerId)).find(
      (v) => v.id === requestId,
    );
    if (!view) throw new NotFoundException('Request not found');
    return view;
  }

  /**
   * 2026-12-13: how THEY hear about this request's status — a call, a text or an email; null =
   * back to their account's choice. A phone method needs a phone on the account, email an email.
   */
  async setContact(
    customerId: number,
    requestId: number,
    method: RequestContactMethod | null,
  ): Promise<FeatureRequestView> {
    const [link, customer] = await Promise.all([
      this.prisma.featureRequestCustomer.findUnique({
        where: {
          featureRequestId_customerId: {
            featureRequestId: requestId,
            customerId,
          },
        },
        select: { id: true },
      }),
      this.prisma.customer.findUnique({
        where: { id: customerId },
        select: { email: true, phoneE164: true },
      }),
    ]);
    if (!link || !customer) throw new NotFoundException('Request not found');
    if ((method === 'CALL' || method === 'SMS') && !customer.phoneE164)
      throw new BadRequestException('Add your phone number first.');
    if (method === 'EMAIL' && !customer.email)
      throw new BadRequestException('Add your email address first.');
    await this.prisma.featureRequestCustomer.update({
      where: { id: link.id },
      data: { contactMethod: method },
    });
    changeFeed.bump(customerId);
    const view = (await this.listForCustomer(customerId)).find(
      (v) => v.id === requestId,
    );
    if (!view) throw new NotFoundException('Request not found');
    return view;
  }

  /** 2026-12-13: one of their files goes (the row, then the R2 object). */
  async removeAttachment(
    customerId: number,
    attachmentId: number,
  ): Promise<void> {
    const a = await this.ownAttachment(customerId, attachmentId);
    await this.prisma.featureRequestAttachment.delete({ where: { id: a.id } });
    await this.deleteKeys([a.storageKey]);
    changeFeed.bump(customerId);
  }

  /** 2026-12-13: one of their own files, to open. */
  async attachmentFile(
    customerId: number,
    attachmentId: number,
  ): Promise<{
    stream: NodeJS.ReadableStream;
    size: number;
    mimeType: string;
    filename: string;
  }> {
    const a = await this.ownAttachment(customerId, attachmentId);
    const head = await this.storage.head(a.storageKey);
    if (!head) throw new NotFoundException('This file is no longer available');
    return {
      stream: await this.storage.getStream(a.storageKey),
      size: head.size,
      mimeType: a.mimeType,
      filename: a.filename,
    };
  }

  private async ownAttachment(customerId: number, attachmentId: number) {
    const a = await this.prisma.featureRequestAttachment.findFirst({
      where: { id: attachmentId, link: { customerId } },
      select: { id: true, storageKey: true, mimeType: true, filename: true },
    });
    if (!a) throw new NotFoundException('File not found');
    return a;
  }

  /** Each staged file to R2; on a failure the ones already stored are removed. */
  private async storeFiles(
    customerId: number,
    files: StagedRequestFile[],
  ): Promise<StoredRequestFile[]> {
    const stored: StoredRequestFile[] = [];
    try {
      for (const f of files) {
        const name = cleanFilename(f.originalname);
        const type = requestFileType(f.originalname);
        if (!type) throw new BadRequestException(REFUSED_FILE_TEXT(name));
        const storageKey = requestFileKey(customerId, type.ext);
        await this.storage.putFile(storageKey, f.path, type.mime);
        stored.push({
          storageKey,
          filename: name,
          mimeType: type.mime,
          sizeBytes: f.size,
        });
      }
    } catch (err) {
      await this.deleteKeys(stored.map((s) => s.storageKey));
      throw err;
    }
    return stored;
  }

  /** The rows, on the customer's own link of the request. */
  private async saveOnLink(
    requestId: number,
    customerId: number,
    stored: StoredRequestFile[],
  ): Promise<void> {
    if (!stored.length) return;
    const link = await this.prisma.featureRequestCustomer.findUniqueOrThrow({
      where: {
        featureRequestId_customerId: {
          featureRequestId: requestId,
          customerId,
        },
      },
      select: { id: true },
    });
    await this.prisma.featureRequestAttachment.createMany({
      data: stored.map((s) => ({ ...s, featureRequestCustomerId: link.id })),
    });
  }

  /** Best-effort: a file left in R2 costs storage, never a failed request. */
  private async deleteKeys(keys: string[]): Promise<void> {
    for (const key of keys)
      await this.storage
        .delete(key)
        .catch((err: unknown) =>
          this.logger.warn(
            `request file ${key} not removed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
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
        const files = await tx.featureRequestAttachment.findMany({
          where: { link: { featureRequestId: id } },
          select: { storageKey: true },
        });
        await tx.featureRequest.delete({ where: { id } });
        return {
          deleted: 'REQUEST' as const,
          others: [] as number[],
          keys: removablePieceKeys(pieces),
          files: files.map((f) => f.storageKey),
        };
      }
      // Their files go with their link (the others' stay).
      const files = await tx.featureRequestAttachment.findMany({
        where: { featureRequestCustomerId: mine.id },
        select: { storageKey: true },
      });
      // The request's own text is the AI's general wording (2026-12-13) — it belongs to no
      // one, so it stays as it is.
      await tx.featureRequestCustomer.delete({ where: { id: mine.id } });
      return {
        deleted: 'LINK' as const,
        others: others.map((o) => o.customerId),
        keys: [] as string[],
        files: files.map((f) => f.storageKey),
      };
    });
    await this.deleteKeys(outcome.files);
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
           AND frc.customerId IS NOT NULL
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
        // step8 (2026-12-20): a comment written with the change goes in the same message.
        const comments = await this.claimComments(
          l.id,
          l.featureRequestId,
          l.notifiedCommentId,
        );
        const error = await this.notify(l, d.status, false, comments).catch(
          (err: unknown) => (err instanceof Error ? err.message : String(err)),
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
      await this.commentTick();
      await this.chatTick();
    } catch (err) {
      this.logger.error(
        `feature request tick failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.ticking = false;
    }
  }

  /**
   * step8 (2026-12-20, request #36): a comment from the team is sent to every customer who
   * asked (links whose `notifiedCommentId` is behind the newest live comment), by their
   * contact method — a call is a text here (the comment is read, not phoned). Runs after the
   * status pass, which already took the comments written with a status change.
   */
  private async commentTick(): Promise<void> {
    const due = await this.prisma.$queryRaw<
      { id: number }[]
    >`SELECT frc.id
        FROM FeatureRequestCustomer frc
        JOIN FeatureRequestComment c
          ON c.featureRequestId = frc.featureRequestId AND c.deletedAt IS NULL
       WHERE frc.customerId IS NOT NULL
         AND frc.notifyError IS NULL
       GROUP BY frc.id, frc.notifiedCommentId
      HAVING MAX(c.id) > COALESCE(frc.notifiedCommentId, 0)
       ORDER BY frc.id ASC
       LIMIT ${BATCH}`;
    for (const d of due) {
      const l = await this.prisma.featureRequestCustomer.findUniqueOrThrow({
        where: { id: Number(d.id) },
        include: NOTIFY_INCLUDE,
      });
      const comments = await this.claimComments(
        l.id,
        l.featureRequestId,
        l.notifiedCommentId,
      );
      if (!comments.length) continue;
      const error = await this.notify(l, null, true, comments).catch(
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      );
      const tag = `feature request #${l.featureRequestId} (customer ${l.customerId}, comment)`;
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
  }

  /**
   * step11 (2026-12-28): the team's PRIVATE messages to one customer (`RequestChat` OUT, not
   * sent yet) go out by their contact method — never a call (text, else email), like comments —
   * with the link where they reply. Claimed (`notifiedAt`) before sending; a failure lands in
   * those rows' `notifyError`.
   */
  private async chatTick(): Promise<void> {
    const due = await this.prisma.requestChat.findMany({
      where: {
        direction: 'OUT',
        customerId: { not: null },
        notifiedAt: null,
        notifyError: null,
        deletedAt: null,
      },
      orderBy: { id: 'asc' },
      take: BATCH * 5,
      select: { id: true, featureRequestCustomerId: true },
    });
    const byLink = new Map<number, number[]>();
    for (const d of due) {
      const ids = byLink.get(d.featureRequestCustomerId) ?? [];
      ids.push(d.id);
      byLink.set(d.featureRequestCustomerId, ids);
    }
    for (const [linkId, ids] of byLink) {
      const stamp = new Date();
      const claimed = await this.prisma.requestChat.updateMany({
        where: { id: { in: ids }, notifiedAt: null },
        data: { notifiedAt: stamp },
      });
      if (!claimed.count) continue;
      const rows = await this.prisma.requestChat.findMany({
        where: { id: { in: ids }, notifiedAt: stamp },
        orderBy: { id: 'asc' },
        select: { id: true, text: true },
      });
      if (!rows.length) continue;
      const l = await this.prisma.featureRequestCustomer.findUnique({
        where: { id: linkId },
        include: NOTIFY_INCLUDE,
      });
      if (!l) continue;
      const error = await this.notify(
        l,
        null,
        true,
        [],
        rows.map((r) => r.text),
      ).catch((err: unknown) =>
        err instanceof Error ? err.message : String(err),
      );
      const tag = `feature request #${l.featureRequestId} (customer ${l.customerId}, chat)`;
      if (error) {
        this.logger.warn(`${tag} not sent: ${error}`);
        await this.prisma.requestChat.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { notifyError: error.slice(0, 512) },
        });
      } else {
        this.logger.log(`${tag}: customer told`);
      }
    }
  }

  /**
   * null = sent, else why not. 2026-12-13: by the request's own contact method (else the
   * account's), falling back down `statusTargets` — a call that cannot be placed is a text, a
   * text that is refused an email. `noCall` = a status call just went unanswered.
   */
  private async notify(
    l: NotifyLink,
    /** null = only the team's new comments (step8 2026-12-20). */
    status: string | null,
    noCall = false,
    comments: readonly string[] = [],
    /** step11 (2026-12-28): the team's private messages to THIS customer (a chat message). */
    chat: readonly string[] = [],
  ): Promise<string | null> {
    // 2026-12-13: a staff member's link (internal app) is never messaged.
    const customerId = l.customerId;
    if (customerId === null) return 'A staff request is never messaged.';
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, deletedAt: null },
      select: { email: true, phoneE164: true, preferredContact: true },
    });
    if (!customer) return 'The customer account no longer exists.';
    const conversation = l.conversationId
      ? await this.prisma.aiConversation.findUnique({
          where: { id: l.conversationId },
          select: { channel: true, peer: true },
        })
      : null;
    const method =
      contactOf(l.contactMethod) ??
      defaultContactMethod(customer.preferredContact);
    const targets = statusTargets(
      method,
      { email: customer.email, phone: customer.phoneE164 },
      {
        sms: this.messenger.smsConfigured,
        call: !noCall && method === 'CALL' && (await this.voice.canCall()),
      },
      {
        channel: conversation?.channel ?? 'BOT',
        peer: conversation?.peer ?? null,
      },
    );
    if (!targets.length) return 'No email address or phone number to send to.';
    // step8 (2026-12-20): written messages end with the request's link; a call says the
    // same without it (a URL read aloud helps nobody).
    const textOf = (link: string | null) =>
      chat.length
        ? featureChatText(l.featureRequest.summary, chat, link)
        : status === null
        ? featureCommentText(l.featureRequest.summary, comments, link)
        : featureStatusText(
            status,
            l.featureRequest.summary,
            l.featureRequest.staffNote,
            { comments, link },
          );
    const link = this.linkTo(l.featureRequestId);
    const message = {
      subject: chat.length
        ? FEATURE_CHAT_SUBJECT
        : status === null
          ? FEATURE_COMMENT_SUBJECT
          : featureStatusSubject(status),
      text: textOf(link),
      spoken: textOf(null),
    };
    const errors: string[] = [];
    for (const target of targets) {
      const error = await this.sendTo(l, customerId, target, message);
      if (error === null) return null;
      errors.push(error);
    }
    return errors.join(' Then: ');
  }

  /** One try of a status message; null = sent (a call = placed). */
  private async sendTo(
    l: NotifyLink,
    customerId: number,
    target: StatusTarget,
    message: { subject: string; text: string; spoken: string },
  ): Promise<string | null> {
    const { text } = message;
    if (target.channel === 'CALL') {
      const scope =
        l.bookId !== null
          ? { customerId, bookId: l.bookId, companyId: l.companyId }
          : await ensureDefaultBook(this.prisma, customerId);
      const placed = await this.voice.callCustomer({
        scope,
        peer: target.to,
        purpose: 'REQUEST_UPDATE',
        script: spokenScript(message.spoken),
      });
      if ('error' in placed) return `The call was not placed (${placed.error}).`;
      // An unanswered call finds the link by it (`callMissed`).
      await this.prisma.featureRequestCustomer.update({
        where: { id: l.id },
        data: { notifyCallSid: placed.callSid },
      });
      return null;
    }
    if (target.channel === 'SMS') {
      const outcome = await this.messenger.send({
        channel: 'SMS',
        to: target.to,
        body: text,
        meta: {
          customerId,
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
            customerId,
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
      subject: message.subject,
      text,
      html: answerHtml(text),
      attachments: [],
    });
  }

  /** 2026-12-13: nobody answered a status call — the same message by text, else email. */
  private async callMissed(callSid: string, status: string): Promise<void> {
    const l = await this.prisma.featureRequestCustomer.findFirst({
      where: { notifyCallSid: callSid },
      include: NOTIFY_INCLUDE,
    });
    if (!l?.notifiedStatus) return;
    // Cleared first: a second report of the same call never sends twice.
    const claimed = await this.prisma.featureRequestCustomer.updateMany({
      where: { id: l.id, notifyCallSid: callSid },
      data: { notifyCallSid: null },
    });
    if (!claimed.count) return;
    const error = await this.notify(l, l.notifiedStatus, true).catch(
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    const tag = `feature request #${l.featureRequestId} (customer ${l.customerId}, ${l.notifiedStatus})`;
    if (error) {
      this.logger.warn(`${tag}: call ${status}, fallback not sent: ${error}`);
      await this.prisma.featureRequestCustomer.update({
        where: { id: l.id },
        data: { notifyError: `The call was not answered. ${error}`.slice(0, 512) },
      });
    } else {
      this.logger.log(`${tag}: call ${status}, told by text / email instead`);
    }
  }
}

interface StoredRequestFile {
  storageKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

/** At most `MAX_FILES_PER_LINK` per person per request; only the allowed types. */
function checkFiles(files: StagedRequestFile[], already: number): void {
  if (already + files.length > MAX_FILES_PER_LINK)
    throw new BadRequestException(
      `A request can have up to ${MAX_FILES_PER_LINK} files.`,
    );
  for (const f of files)
    if (!requestFileType(f.originalname))
      throw new BadRequestException(
        REFUSED_FILE_TEXT(cleanFilename(f.originalname)),
      );
}

/** The staged copies always go (R2 holds the file now, or it was refused). */
async function discardStaged(files: StagedRequestFile[]): Promise<void> {
  await Promise.all(files.map((f) => unlink(f.path).catch(() => undefined)));
}
