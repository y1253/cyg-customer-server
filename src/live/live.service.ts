import {
  BadGatewayException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import ffmpegPath from 'ffmpeg-static';
import type WebSocket from 'ws';
import { OpenAiClient } from '../ai/openai.client';
import { withAiUsage } from '../ai/ai-usage.context';
import { AiUsageService } from '../ai-usage/ai-usage.service';
import { AssistantService } from '../assistant/assistant.service';
import { changeFeed } from '../assistant/change-feed';
import { STRONG_APP_GUIDE } from '../assistant/strong-ai-guide';
import { ensureDefaultBook, ownBook } from '../bookkeeping/books';
import type { BookScope } from '../bookkeeping/scope';
import {
  cleanSummary,
  cleanType,
  mayAddRequest,
  REQUEST_MAX,
  TYPED_PER_DAY,
  type FeatureType,
} from '../feature-requests/feature-requests.store';
import { RequestFilerService } from '../feature-requests/request-filer.service';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { VoiceCallsService } from '../voice/voice-calls.service';
import { DEFAULT_REALTIME_MODEL, languageName } from '../voice/voice.util';
import { LiveRecording } from './live-recording';
import { LiveRun, type LiveRunHost } from './live-run';
import {
  audioArgs,
  callIdFromLocation,
  clock,
  ffmpegArgs,
  guideHits,
  LIVE_TOOLS,
  liveInstructions,
  liveSessionConfig,
  LIVE_MAX_MINUTES,
  liveVideoKey,
  nextSteps,
  type BookFacts,
  recordingRequestText,
  TRANSCRIBE_MAX_BYTES,
  transcriptForSummary,
  transcriptText,
  type TranscriptLine,
} from './live.util';
import {
  parseWriteUp,
  pieceArgs,
  pieceAroundFiling,
  pieceVideoKey,
  RECORDING_REQUESTS_SCHEMA,
  RECORDING_REQUESTS_SYSTEM,
  SESSION_SUMMARY_SCHEMA,
  SESSION_SUMMARY_SYSTEM,
  sessionPieces,
  timedLines,
  type Piece,
  type SessionRequest,
  type SessionWriteUp,
} from './session-requests.util';

/** A session's mp4: in R2 (`key`) and still on disk (`path`) while its pieces are cut. */
interface SessionVideo {
  key: string;
  bytes: number;
  path: string;
}

const CALLS_URL = 'https://api.openai.com/v1/realtime/calls';

type Json = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A browser's live websocket, once it said who it is. */
export interface LiveSocket {
  ws: WebSocket;
  customerId: number;
  /** The session this socket is recording, if any. */
  recordingFor: number | null;
}

/**
 * 2026-12-09: a screen recording from the bug button — the customer's tab, mouse and voice,
 * no AI. Its request is filed when it stops; the video is made like a live session's.
 */
interface RecordSession {
  id: number;
  customerId: number;
  scope: BookScope;
  type: FeatureType;
  summary: string;
  details: string;
  startedAt: number;
  recording: LiveRecording;
  timer: NodeJS.Timeout;
  ending: boolean;
}

/**
 * 2026-12-08 — live assistance. Starts a session (OpenAI Realtime over the browser's WebRTC,
 * joined here by a sideband websocket), routes the agent's screen tools to the customer's
 * browser over the live websocket, and when it ends turns the browser's recording into an
 * mp4 in R2 and writes the AI's summary — filing a request that came out of it.
 */
@Injectable()
export class LiveService implements LiveRunHost, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LiveService.name);
  private readonly sockets = new Map<number, Set<LiveSocket>>();
  private readonly runs = new Map<number, LiveRun>();
  /** Ended runs still finishing: the browser's last recording chunks and `rec-end` reach them. */
  private readonly finishing = new Map<number, LiveRun>();
  /** Screen recordings (no AI), from the start until their video is saved. */
  private readonly recordings = new Map<number, RecordSession>();
  private readonly pending = new Map<
    string,
    {
      customerId: number;
      resolve: (v: Json | null) => void;
      timer: NodeJS.Timeout;
    }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly assistant: AssistantService,
    private readonly openai: OpenAiClient,
    private readonly storage: ObjectStorageService,
    private readonly usageService: AiUsageService,
    private readonly voice: VoiceCallsService,
    /** step8: files each request of a session (or joins the same open one). */
    private readonly filer: RequestFilerService,
  ) {}

  /** A session cut off by a restart can never be finished: its call and recording are gone. */
  async onModuleInit(): Promise<void> {
    await this.prisma.liveSession
      .updateMany({
        where: { status: { in: ['ACTIVE', 'PROCESSING'] } },
        data: {
          status: 'FAILED',
          error: 'The server restarted during the session.',
          endedAt: new Date(),
        },
      })
      .catch(() => undefined);
  }

  onModuleDestroy(): void {
    for (const run of this.runs.values()) run.close();
    for (const rec of this.recordings.values()) clearTimeout(rec.timer);
  }

  private get key(): string | null {
    return this.config.get<string>('OPENAI_API_KEY')?.trim() || null;
  }

  // ---- sockets ----------------------------------------------------------------------------

  addSocket(s: LiveSocket): void {
    const set = this.sockets.get(s.customerId) ?? new Set<LiveSocket>();
    set.add(s);
    this.sockets.set(s.customerId, set);
  }

  removeSocket(s: LiveSocket): void {
    this.sockets.get(s.customerId)?.delete(s);
    if (!this.sockets.get(s.customerId)?.size)
      this.sockets.delete(s.customerId);
    // The tab that was recording is gone: the session cannot go on.
    const rec =
      s.recordingFor !== null ? this.recordings.get(s.recordingFor) : undefined;
    if (rec) {
      void rec.recording.end();
      this.endRecording(rec, 'the tab was closed');
    } else if (s.recordingFor !== null) {
      const run = this.runOf(s.recordingFor);
      if (run) {
        void run.endRecording();
        this.ended(run, 'the tab was closed');
      }
    }
  }

  private broadcast(customerId: number, msg: Json): void {
    const text = JSON.stringify(msg);
    for (const s of this.sockets.get(customerId) ?? []) {
      if (s.ws.readyState === 1) s.ws.send(text);
    }
  }

  /** A live run, or one that ended and is still being saved. */
  private runOf(id: number): LiveRun | undefined {
    return this.runs.get(id) ?? this.finishing.get(id);
  }

  /** One JSON message from an authenticated browser. */
  onMessage(s: LiveSocket, msg: Json): void {
    const sessionId = Number(msg.sessionId);
    const rec = this.recordings.get(sessionId);
    if (rec && rec.customerId === s.customerId) {
      if (msg.type === 'rec-start' && !rec.ending) s.recordingFor = rec.id;
      else if (msg.type === 'rec-end') void rec.recording.end();
      else if (msg.type === 'stop') this.endRecording(rec, 'they stopped it');
      return;
    }
    const run = this.runOf(sessionId);
    if (msg.type === 'result') {
      const id = typeof msg.requestId === 'string' ? msg.requestId : '';
      const p = this.pending.get(id);
      if (p && p.customerId === s.customerId) {
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.resolve((msg.result as Json) ?? null);
      }
      return;
    }
    if (!run || run.customerId !== s.customerId) return;
    if (run.ending && msg.type !== 'rec-end') return;
    switch (msg.type) {
      case 'connected':
        run.greet();
        return;
      case 'pointer':
        run.onPointer(msg.pointer);
        return;
      case 'page':
        run.onPage(msg.page);
        return;
      case 'frame':
        run.onFrame(msg.frame);
        return;
      case 'rec-start':
        s.recordingFor = run.id;
        return;
      case 'rec-end':
        void run.endRecording();
        return;
      case 'stop':
        this.ended(run, 'the customer stopped it');
        return;
      default:
        return;
    }
  }

  /** A binary frame = the next chunk of the session this socket records. */
  onBinary(s: LiveSocket, chunk: Buffer): void {
    if (s.recordingFor === null) return;
    const rec = this.recordings.get(s.recordingFor);
    if (rec) {
      if (rec.customerId === s.customerId) rec.recording.write(chunk);
      return;
    }
    const run = this.runOf(s.recordingFor);
    if (run && run.customerId === s.customerId) run.onRecording(chunk);
  }

  // ---- LiveRunHost ------------------------------------------------------------------------

  command(run: LiveRun, action: Json, timeoutMs: number): Promise<Json | null> {
    if (!this.sockets.get(run.customerId)?.size) return Promise.resolve(null);
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve(null);
      }, timeoutMs);
      this.pending.set(requestId, {
        customerId: run.customerId,
        resolve,
        timer,
      });
      this.broadcast(run.customerId, {
        type: 'command',
        sessionId: run.id,
        requestId,
        command: action,
      });
    });
  }

  /** `book_status`: what is waiting in the session's book, counted live. */
  private async bookFacts(scope: BookScope): Promise<BookFacts> {
    const book = { customerId: scope.customerId, bookId: scope.bookId };
    const [byStatus, problems, unnamedRows, uncategorizedRows, files, banks] =
      await Promise.all([
        this.prisma.bankStatement.groupBy({
          by: ['status'],
          where: { ...book, deletedAt: null },
          _count: { _all: true },
        }),
        // `StatementError.statementId` is a plain id: keep the live DONE statements' only.
        this.prisma.statementError
          .findMany({
            where: { ...book, resolvedAt: null },
            select: { statementId: true },
            distinct: ['statementId'],
          })
          .then(async (rows) =>
            rows.length
              ? this.prisma.bankStatement.count({
                  where: {
                    id: { in: rows.map((r) => r.statementId) },
                    deletedAt: null,
                    status: 'DONE',
                  },
                })
              : 0,
          ),
        this.prisma.bankTransaction.count({
          where: {
            ...book,
            splitOfId: null,
            name: null,
            statement: { deletedAt: null, status: 'DONE' },
          },
        }),
        this.prisma.bankTransaction.count({
          where: {
            ...book,
            offsetAccount: 'Uncategorized',
            statement: { deletedAt: null, status: 'DONE' },
          },
        }),
        this.prisma.transactionAttachment.count({
          where: {
            ...book,
            deletedAt: null,
            status: { in: ['UNMATCHED', 'FAILED'] },
          },
        }),
        this.prisma.plaidItem.count({
          where: {
            ...book,
            deletedAt: null,
            status: { in: ['LOGIN_REQUIRED', 'ERROR'] },
          },
        }),
      ]);
    const count = (...statuses: string[]) =>
      byStatus
        .filter((g) => statuses.includes(g.status))
        .reduce((s, g) => s + g._count._all, 0);
    return {
      statements: count(
        'UPLOADED',
        'PENDING',
        'PROCESSING',
        'DONE',
        'FAILED',
        'NEEDS_REVIEW',
      ),
      uploaded: count('UPLOADED'),
      reading: count('PENDING', 'PROCESSING'),
      withProblems: count('FAILED', 'NEEDS_REVIEW') + problems,
      unnamedRows,
      uncategorizedRows,
      filesWaiting: files,
      banksToSignIn: banks,
    };
  }

  async tool(run: LiveRun, name: string, args: Json): Promise<string> {
    if (name === 'book_status') {
      const facts = await this.bookFacts(run.scope);
      return JSON.stringify({ nextSteps: nextSteps(facts), counts: facts });
    }
    if (name === 'lookup_help') {
      const hits = guideHits(STRONG_APP_GUIDE, str(args.question));
      return JSON.stringify(
        hits
          ? { guide: hits }
          : { guide: null, note: 'Nothing in the guide matches.' },
      );
    }
    if (name === 'request_feature') {
      const summary = cleanSummary(str(args.summary));
      const request = str(args.request).trim().slice(0, REQUEST_MAX);
      if (!summary && !request)
        return JSON.stringify({ error: 'Say what they want.' });
      // step8: each ask is its own request (its video piece is cut when the session ends).
      const type = cleanType(args.type);
      const filed = await this.filer.file({
        scope: run.scope,
        channel: 'LIVE',
        conversationId: null,
        messageId: null,
        type,
        summary,
        request,
      });
      if (!run.filed.some((f) => f.id === filed.id))
        run.filed.push({ id: filed.id, t: run.elapsed, type, summary: filed.summary });
      run.note(
        'ACTION',
        `filed the request “${summary || request.slice(0, 80)}”${filed.joined ? ' (others asked for it too)' : ''}`,
      );
      changeFeed.bump(run.customerId);
      return JSON.stringify({
        ok: true,
        requestId: filed.id,
        alreadyAskedByOthers: filed.joined,
        note: `Saved${filed.joined ? ' — others already asked for the same, so they were added to it' : ''}. They can follow it, and its place in line, under Building together; the team will watch this part of the session.`,
      });
    }
    return JSON.stringify({ error: `unknown tool ${name}` });
  }

  usage(run: LiveRun, kind: 'realtime' | 'transcribe', usage: unknown): void {
    if (!usage) return;
    this.usageService.recordFor(
      {
        customerId: run.customerId,
        bookId: run.scope.bookId,
        companyId: run.scope.companyId,
        feature: 'LIVE',
      },
      run.model,
      kind,
      usage,
      0,
    );
  }

  ended(run: LiveRun, reason: string): void {
    if (!this.runs.has(run.id)) return;
    this.runs.delete(run.id);
    this.finishing.set(run.id, run);
    run.close();
    void this.hangUp(run.callId);
    this.broadcast(run.customerId, {
      type: 'ended',
      sessionId: run.id,
      reason,
    });
    this.logger.log(`session ${run.id} ended (${reason}), ${run.elapsed}s`);
    void this.finish(run)
      .catch((err: unknown) =>
        this.logger.error(
          `session ${run.id} not finished: ${err instanceof Error ? err.message : String(err)}`,
        ),
      )
      .finally(() => this.finishing.delete(run.id));
  }

  // ---- start / stop -----------------------------------------------------------------------

  async start(
    customerId: number,
    input: { sdp: string; bookId?: number },
  ): Promise<{ sessionId: number; sdp: string }> {
    const key = this.key;
    if (!this.assistant.enabled || !key)
      throw new ServiceUnavailableException(
        'Live assistance is not available right now.',
      );
    if (await this.assistant.isOverLimit(customerId))
      throw new HttpException(
        'You reached today’s limit of AI help. Try again tomorrow.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    if (this.activeRecording(customerId))
      throw new ConflictException(
        'Stop your screen recording first, then start live assistance.',
      );
    // One session per customer: a new one (a reload, a second tab) ends the old.
    for (const run of [...this.runs.values()]) {
      if (run.customerId === customerId)
        this.ended(run, 'a new session started');
    }

    const scope: BookScope = input.bookId
      ? await ownBook(this.prisma, customerId, input.bookId)
      : await ensureDefaultBook(this.prisma, customerId);
    const [customer, book, settings] = await Promise.all([
      this.prisma.customer.findUnique({
        where: { id: customerId },
        select: { name: true },
      }),
      this.prisma.book.findUnique({
        where: { id: scope.bookId },
        select: { name: true },
      }),
      this.voice.settings(),
    ]);
    const model =
      this.config.get<string>('OPENAI_REALTIME_MODEL')?.trim() ||
      DEFAULT_REALTIME_MODEL;
    const row = await this.prisma.liveSession.create({
      data: {
        customerId,
        bookId: scope.bookId,
        companyId: scope.companyId,
        voiceChannel: 'WEB',
        voiceProvider: 'OPENAI_REALTIME',
        voiceModel: model,
      },
    });

    const instructions = liveInstructions({
      customerName: customer?.name ?? '',
      language: languageName(settings.language),
      bookName: book?.name ?? null,
    });
    const form = new FormData();
    form.set('sdp', input.sdp);
    form.set(
      'session',
      JSON.stringify(
        liveSessionConfig({
          model,
          instructions,
          voice: settings.voice,
          tools: LIVE_TOOLS,
        }),
      ),
    );
    let answer: string;
    let callId: string | null;
    try {
      const res = await fetch(CALLS_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form,
        signal: AbortSignal.timeout(20_000),
      });
      answer = await res.text();
      if (!res.ok)
        throw new Error(`OpenAI ${res.status}: ${answer.slice(0, 300)}`);
      callId = callIdFromLocation(res.headers.get('location'));
      if (!callId) throw new Error('OpenAI sent no call id');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`session ${row.id}: call not opened — ${message}`);
      await this.prisma.liveSession.update({
        where: { id: row.id },
        data: {
          status: 'FAILED',
          endedAt: new Date(),
          error: message.slice(0, 512),
        },
      });
      throw new BadGatewayException(
        'The live assistant could not start. Try again.',
      );
    }

    const first = (customer?.name ?? '').trim().split(/\s+/)[0] || 'them';
    const run = new LiveRun(
      row.id,
      customerId,
      scope,
      callId,
      model,
      join(tmpdir(), `cyg-live-${row.id}.webm`),
      this,
      `Greet ${first} by first name in one short sentence, say you can see their screen now, and ask what they would like to show you.`,
    );
    this.runs.set(row.id, run);
    await this.prisma.liveSession.update({
      where: { id: row.id },
      data: { realtimeCallId: callId },
    });
    run.connect(key);
    this.logger.log(
      `session ${row.id} started for customer ${customerId} (${callId})`,
    );
    return { sessionId: row.id, sdp: answer };
  }

  stop(customerId: number, sessionId: number): void {
    const rec = this.recordings.get(sessionId);
    if (rec && rec.customerId === customerId) {
      this.endRecording(rec, 'they stopped it');
      return;
    }
    const run = this.runs.get(sessionId);
    if (run && run.customerId === customerId)
      this.ended(run, 'the customer stopped it');
  }

  private async hangUp(callId: string): Promise<void> {
    const key = this.key;
    if (!key) return;
    await fetch(`${CALLS_URL}/${encodeURIComponent(callId)}/hangup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  }

  // ---- after the session ------------------------------------------------------------------

  /**
   * The video (ffmpeg → R2), then the summary with every request asked in it — each filed (or
   * joined to the same open one) with its own piece of the video — then DONE.
   */
  private async finish(run: LiveRun): Promise<void> {
    const durationSec = run.elapsed;
    await this.prisma.liveSession.update({
      where: { id: run.id },
      data: {
        status: 'PROCESSING',
        endedAt: new Date(),
        durationSec,
        transcript: transcriptText(run.transcript),
      },
    });
    changeFeed.bump(run.customerId);
    await run.waitForRecording();

    let videoError: string | null = null;
    let video: SessionVideo | null = null;
    if (run.hasRecording) {
      try {
        video = await this.makeVideo(run.recordingPath, run.customerId, run.id);
      } catch (err) {
        videoError = err instanceof Error ? err.message : String(err);
        this.logger.warn(`session ${run.id}: no video — ${videoError}`);
      }
    } else {
      videoError = 'No recording reached the server.';
    }
    await fs.rm(run.recordingPath, { force: true }).catch(() => undefined);

    try {
      const writeUp = await this.summarize(run);
      const items: SessionRequest[] = writeUp?.requests.slice() ?? [];
      // A request the agent filed that the summary did not place: the minutes before it.
      for (const f of run.filed)
        if (!items.some((i) => i.filedId === f.id))
          items.push({
            filedId: f.id,
            type: f.type,
            summary: f.summary,
            request: '',
            ...pieceAroundFiling(f.t, durationSec),
          });
      const filed = await this.fileWithPieces(
        { id: run.id, customerId: run.customerId, scope: run.scope, channel: 'LIVE' },
        durationSec,
        video,
        items,
      );
      await this.prisma.liveSession.update({
        where: { id: run.id },
        data: {
          status: video || run.transcript.length ? 'DONE' : 'FAILED',
          videoKey: video?.key ?? null,
          videoBytes: video?.bytes ?? null,
          videoMime: video ? 'video/mp4' : null,
          summary:
            writeUp?.summary ||
            (run.transcript.length ? null : 'Nothing was said in this session.'),
          error: videoError?.slice(0, 512) ?? null,
        },
      });
      changeFeed.bump(run.customerId);
      this.logger.log(
        `session ${run.id} saved: video ${video ? `${Math.round(video.bytes / 1024)} kB` : 'none'}, requests ${filed.join(', ') || 'none'}`,
      );
    } finally {
      if (video) await fs.rm(video.path, { force: true }).catch(() => undefined);
    }
  }

  /** The session's mp4, in R2 AND kept on disk (`path`) to cut the pieces from — the caller removes it. */
  private async makeVideo(
    recordingPath: string,
    customerId: number,
    sessionId: number,
  ): Promise<SessionVideo> {
    const out = recordingPath.replace(/\.webm$/, '.mp4');
    try {
      await runFfmpeg(ffmpegArgs(recordingPath, out));
      const { size } = await fs.stat(out);
      if (!size) throw new Error('ffmpeg wrote an empty video');
      const key = liveVideoKey(customerId, sessionId);
      await this.storage.putFile(key, out, 'video/mp4');
      return { key, bytes: size, path: out };
    } catch (err) {
      await fs.rm(out, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  /**
   * step8: files every request of a session (a filed one only gets its piece; a new one goes
   * through the filer, so it may join someone else's) and cuts one video piece each. Returns
   * the request ids.
   */
  private async fileWithPieces(
    session: {
      id: number;
      customerId: number;
      scope: BookScope;
      channel: 'LIVE' | 'RECORD';
    },
    durationSec: number | null,
    video: SessionVideo | null,
    items: SessionRequest[],
  ): Promise<number[]> {
    const pieces = sessionPieces(items, durationSec);
    const made: Array<{ videoId: number; requestId: number; piece: Piece }> = [];
    for (const [i, item] of items.entries()) {
      const piece = pieces[i];
      try {
        if (item.filedId !== null) {
          const v = await this.prisma.requestVideo.create({
            data: {
              featureRequestId: item.filedId,
              liveSessionId: session.id,
              customerId: session.customerId,
              startSec: piece.start,
              endSec: piece.end,
            },
            select: { id: true },
          });
          made.push({ videoId: v.id, requestId: item.filedId, piece });
        } else {
          const f = await this.filer.file({
            scope: session.scope,
            channel: session.channel,
            conversationId: null,
            messageId: null,
            type: item.type,
            summary: item.summary,
            request: item.request.slice(0, REQUEST_MAX),
            video: {
              liveSessionId: session.id,
              startSec: piece.start,
              endSec: piece.end,
            },
          });
          if (f.videoId !== null)
            made.push({ videoId: f.videoId, requestId: f.id, piece });
        }
      } catch (err) {
        this.logger.warn(
          `session ${session.id}: request “${item.summary}” not filed — ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    for (const m of made) await this.cutPiece(session, video, m);
    return [...new Set(made.map((m) => m.requestId))];
  }

  /** One request's piece: the whole video's key, or a cut of it. Never throws. */
  private async cutPiece(
    session: { id: number; customerId: number },
    video: SessionVideo | null,
    m: { videoId: number; requestId: number; piece: Piece },
  ): Promise<void> {
    const fail = (error: string) =>
      this.prisma.requestVideo
        .update({
          where: { id: m.videoId },
          data: { status: 'FAILED', error: error.slice(0, 512) },
        })
        .catch(() => undefined);
    if (!video) {
      await fail('No video was made of this session.');
      return;
    }
    if (m.piece.whole) {
      await this.prisma.requestVideo.update({
        where: { id: m.videoId },
        data: {
          status: 'DONE',
          videoKey: video.key,
          videoBytes: video.bytes,
          startSec: 0,
          endSec: m.piece.end || null,
        },
      });
      return;
    }
    const out = video.path.replace(/\.mp4$/, `-r${m.requestId}-${m.videoId}.mp4`);
    try {
      await runFfmpeg(pieceArgs(video.path, out, m.piece.start, m.piece.end));
      const { size } = await fs.stat(out);
      if (!size) throw new Error('ffmpeg wrote an empty piece');
      const key = pieceVideoKey(session.customerId, session.id, m.requestId);
      await this.storage.putFile(key, out, 'video/mp4');
      await this.prisma.requestVideo.update({
        where: { id: m.videoId },
        data: { status: 'DONE', videoKey: key, videoBytes: size },
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.logger.warn(`session ${session.id}: piece ${m.videoId} not cut — ${error}`);
      await fail(error);
    } finally {
      await fs.rm(out, { force: true }).catch(() => undefined);
    }
  }

  private async summarize(run: LiveRun): Promise<SessionWriteUp | null> {
    if (!run.transcript.some((l) => l.who === 'USER')) return null;
    const model =
      this.config.get<string>('OPENAI_ASSISTANT_MODEL')?.trim() || 'gpt-4.1';
    const filed = run.filed.length
      ? `FILED REQUESTS (by the agent during the session)\n${run.filed
          .map((f) => `#${f.id} at [${clock(f.t)}] · ${f.type} · ${f.summary}`)
          .join('\n')}\n\n`
      : '';
    try {
      const raw = await withAiUsage(
        {
          customerId: run.customerId,
          bookId: run.scope.bookId,
          companyId: run.scope.companyId,
          feature: 'LIVE',
        },
        () =>
          this.openai.chat({
            model,
            system: SESSION_SUMMARY_SYSTEM,
            user: `${filed}TRANSCRIPT\n${transcriptForSummary(run.transcript).slice(-60_000)}`,
            jsonSchema: {
              name: SESSION_SUMMARY_SCHEMA.name,
              schema: SESSION_SUMMARY_SCHEMA.schema as unknown as Record<
                string,
                unknown
              >,
            },
            temperature: 0.2,
            timeoutMs: 90_000,
          }),
      );
      return parseWriteUp(
        raw,
        run.filed.map((f) => f.id),
      );
    } catch (err) {
      this.logger.warn(
        `session ${run.id}: no summary — ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  // ---- screen recordings from the bug button (2026-12-09) ---------------------------------

  private activeRecording(customerId: number): RecordSession | undefined {
    for (const rec of this.recordings.values())
      if (rec.customerId === customerId && !rec.ending) return rec;
    return undefined;
  }

  /**
   * Starts a screen recording: no AI, only the browser's recording over the live socket
   * (`rec-start`, binary chunks, `rec-end`). Not while live assistance runs; a second one
   * ends the first. Counts toward the requests a customer may add a day.
   */
  async startRecording(
    customerId: number,
    input: {
      type: FeatureType;
      summary?: string;
      details?: string;
      bookId?: number;
    },
  ): Promise<{ sessionId: number; maxMinutes: number }> {
    for (const run of this.runs.values())
      if (run.customerId === customerId)
        throw new ConflictException(
          'Stop live assistance first, then record your screen.',
        );
    const old = this.activeRecording(customerId);
    if (old) this.endRecording(old, 'a new recording started');
    if (!(await mayAddRequest(this.prisma, customerId)))
      throw new HttpException(
        `You can send up to ${TYPED_PER_DAY} requests a day. Please try again tomorrow.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    const scope: BookScope = input.bookId
      ? await ownBook(this.prisma, customerId, input.bookId)
      : await ensureDefaultBook(this.prisma, customerId);
    const row = await this.prisma.liveSession.create({
      data: {
        customerId,
        bookId: scope.bookId,
        companyId: scope.companyId,
        mode: 'RECORD',
        voiceChannel: 'WEB',
        voiceProvider: 'NONE',
      },
    });
    const rec: RecordSession = {
      id: row.id,
      customerId,
      scope,
      type: cleanType(input.type),
      summary: cleanSummary(input.summary ?? ''),
      details: (input.details ?? '').trim().slice(0, REQUEST_MAX),
      startedAt: Date.now(),
      recording: new LiveRecording(
        row.id,
        join(tmpdir(), `cyg-live-${row.id}.webm`),
      ),
      timer: setTimeout(
        () => this.endRecording(rec, `the ${LIVE_MAX_MINUTES}-minute limit`),
        LIVE_MAX_MINUTES * 60_000,
      ),
      ending: false,
    };
    this.recordings.set(row.id, rec);
    this.logger.log(`recording ${row.id} started for customer ${customerId}`);
    return { sessionId: row.id, maxMinutes: LIVE_MAX_MINUTES };
  }

  private endRecording(rec: RecordSession, reason: string): void {
    if (rec.ending) return;
    rec.ending = true;
    clearTimeout(rec.timer);
    this.broadcast(rec.customerId, {
      type: 'ended',
      sessionId: rec.id,
      reason,
    });
    this.logger.log(
      `recording ${rec.id} ended (${reason}), ${Math.round((Date.now() - rec.startedAt) / 1000)}s`,
    );
    void this.finishRecording(rec)
      .catch((err: unknown) =>
        this.logger.error(
          `recording ${rec.id} not finished: ${err instanceof Error ? err.message : String(err)}`,
        ),
      )
      .finally(() => this.recordings.delete(rec.id));
  }

  /**
   * step8: the session shows on Building together as "Writing up your request…" while
   * PROCESSING; then the video (ffmpeg → R2), what they said WITH times, and the AI's
   * write-up of every request in it — each filed (or joined to the same open one) with its own
   * piece of the video. Nothing said / the AI failed → one request from what they typed.
   */
  private async finishRecording(rec: RecordSession): Promise<void> {
    const durationSec = Math.round((Date.now() - rec.startedAt) / 1000);
    await this.prisma.liveSession.update({
      where: { id: rec.id },
      data: { status: 'PROCESSING', endedAt: new Date(), durationSec },
    });
    changeFeed.bump(rec.customerId);
    await rec.recording.waitForEnd();

    const path = rec.recording.path;
    let video: SessionVideo | null = null;
    let error: string | null = null;
    let lines: TranscriptLine[] = [];
    try {
      if (rec.recording.hasData) {
        try {
          video = await this.makeVideo(path, rec.customerId, rec.id);
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
          this.logger.warn(`recording ${rec.id}: no video — ${error}`);
        }
        lines = await this.transcribeRecording(rec, path);
      } else {
        error = 'No recording reached the server.';
      }
      await fs.rm(path, { force: true }).catch(() => undefined);

      // The customer sees the AI's write-up, never the raw transcript (staff have that).
      const writeUp = await this.recordingWriteUp(rec, lines);
      let items: SessionRequest[] = writeUp?.requests ?? [];
      if (!items.length)
        items = [
          {
            filedId: null,
            type: rec.type,
            summary: rec.summary || 'Screen recording',
            request: recordingRequestText(rec.details, REQUEST_MAX),
            startSec: 0,
            endSec: durationSec,
          },
        ];
      else if (items.length === 1)
        // One request: the type they picked, and a title they typed, win.
        items = [
          {
            ...items[0],
            type: rec.type,
            summary: rec.summary || items[0].summary || 'Screen recording',
          },
        ];
      const filed = await this.fileWithPieces(
        { id: rec.id, customerId: rec.customerId, scope: rec.scope, channel: 'RECORD' },
        durationSec,
        video,
        items,
      );
      await this.prisma.liveSession.update({
        where: { id: rec.id },
        data: {
          status: video ? 'DONE' : 'FAILED',
          videoKey: video?.key ?? null,
          videoBytes: video?.bytes ?? null,
          videoMime: video ? 'video/mp4' : null,
          transcript: lines.length ? transcriptText(lines) : null,
          error: error?.slice(0, 512) ?? null,
        },
      });
      changeFeed.bump(rec.customerId);
      this.logger.log(
        `recording ${rec.id} saved: video ${video ? `${Math.round(video.bytes / 1024)} kB` : 'none'}, ${lines.length} lines said, requests ${filed.join(', ') || 'none'}`,
      );
    } finally {
      if (video) await fs.rm(video.path, { force: true }).catch(() => undefined);
    }
  }

  /** What the customer said while recording, phrase by phrase with its time ([] = nothing). */
  private async transcribeRecording(
    rec: RecordSession,
    path: string,
  ): Promise<TranscriptLine[]> {
    const out = path.replace(/\.webm$/, '.m4a');
    try {
      await runFfmpeg(audioArgs(path, out));
      const { size } = await fs.stat(out);
      if (!size || size > TRANSCRIBE_MAX_BYTES) return [];
      const audio = await fs.readFile(out);
      return await withAiUsage(
        {
          customerId: rec.customerId,
          bookId: rec.scope.bookId,
          companyId: rec.scope.companyId,
          feature: 'LIVE',
        },
        async () => {
          try {
            const timed = await this.openai.transcribeTimed(
              audio,
              'recording.m4a',
              'audio/mp4',
            );
            const lines = timedLines(timed.segments);
            if (lines.length) return lines;
            if (timed.text) return [{ t: 0, who: 'USER' as const, text: timed.text }];
          } catch (err) {
            this.logger.warn(
              `recording ${rec.id}: no timed transcript — ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          // No times: one line, so a recording still becomes ONE request.
          const text = (
            await this.openai.transcribe(audio, 'recording.m4a', 'audio/mp4')
          ).trim();
          return text ? [{ t: 0, who: 'USER' as const, text }] : [];
        },
      );
    } catch (err) {
      this.logger.warn(
        `recording ${rec.id}: not transcribed — ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    } finally {
      await fs.rm(out, { force: true }).catch(() => undefined);
    }
  }

  /** What they said, written up as their request(s), each with its part of the video. */
  private async recordingWriteUp(
    rec: RecordSession,
    lines: TranscriptLine[],
  ): Promise<SessionWriteUp | null> {
    if (!lines.length) return null;
    const model =
      this.config.get<string>('OPENAI_ASSISTANT_MODEL')?.trim() || 'gpt-4.1';
    try {
      const raw = await withAiUsage(
        {
          customerId: rec.customerId,
          bookId: rec.scope.bookId,
          companyId: rec.scope.companyId,
          feature: 'LIVE',
        },
        () =>
          this.openai.chat({
            model,
            system: RECORDING_REQUESTS_SYSTEM,
            user: [
              `They chose: ${rec.type === 'BUG' ? 'report a bug' : 'suggest a feature'}.`,
              rec.summary ? `TITLE THEY TYPED\n${rec.summary}` : '',
              rec.details ? `DETAILS THEY TYPED\n${rec.details}` : '',
              `WHAT THEY SAID\n${transcriptForSummary(lines).slice(0, 40_000)}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
            jsonSchema: {
              name: RECORDING_REQUESTS_SCHEMA.name,
              schema: RECORDING_REQUESTS_SCHEMA.schema as unknown as Record<
                string,
                unknown
              >,
            },
            temperature: 0.2,
            timeoutMs: 90_000,
          }),
      );
      return parseWriteUp(raw);
    } catch (err) {
      this.logger.warn(
        `recording ${rec.id}: not written up — ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
}

/** Runs the bundled ffmpeg; rejects with its last stderr lines. */
function runFfmpeg(args: string[]): Promise<void> {
  const bin = ffmpegPath as unknown as string | null;
  if (!bin) return Promise.reject(new Error('ffmpeg is not installed'));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d: Buffer) => {
      err = (err + d.toString()).slice(-2000);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 20 * 60_000);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else
        reject(
          new Error(
            `ffmpeg exited ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`,
          ),
        );
    });
  });
}
