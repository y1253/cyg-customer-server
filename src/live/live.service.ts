import {
  BadGatewayException,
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
  REQUEST_MAX,
  saveFeatureRequest,
} from '../feature-requests/feature-requests.store';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { VoiceCallsService } from '../voice/voice-calls.service';
import { DEFAULT_REALTIME_MODEL, languageName } from '../voice/voice.util';
import { LiveRun, type LiveRunHost } from './live-run';
import {
  callIdFromLocation,
  ffmpegArgs,
  guideHits,
  LIVE_TOOLS,
  liveInstructions,
  liveSessionConfig,
  liveVideoKey,
  nextSteps,
  parseSummary,
  type BookFacts,
  parseTranscript,
  SUMMARY_SCHEMA,
  SUMMARY_SYSTEM,
  transcriptForSummary,
  transcriptText,
} from './live.util';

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

export interface LiveSessionView {
  id: number;
  status: string;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
  summary: string | null;
  hasVideo: boolean;
  voiceChannel: string;
  request: { id: number; summary: string; status: string } | null;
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
    if (s.recordingFor !== null) {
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
      const id = await this.fileRequest(
        run.id,
        run.scope,
        summary,
        request,
        run.featureRequestId,
      );
      run.featureRequestId = id;
      run.note(
        'ACTION',
        `filed the request “${summary || request.slice(0, 80)}”`,
      );
      changeFeed.bump(run.customerId);
      return JSON.stringify({
        ok: true,
        requestId: id,
        note: 'Saved. They can follow it under Building together; the team will watch this session.',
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

  /** The video (ffmpeg → R2), then the summary and a request, then DONE. */
  private async finish(run: LiveRun): Promise<void> {
    const durationSec = run.elapsed;
    await this.prisma.liveSession.update({
      where: { id: run.id },
      data: {
        status: 'PROCESSING',
        endedAt: new Date(),
        durationSec,
        transcript: transcriptText(run.transcript),
        featureRequestId: run.featureRequestId,
      },
    });
    changeFeed.bump(run.customerId);
    await run.waitForRecording();

    let videoError: string | null = null;
    let video: { key: string; bytes: number } | null = null;
    if (run.hasRecording) {
      try {
        video = await this.makeVideo(run);
      } catch (err) {
        videoError = err instanceof Error ? err.message : String(err);
        this.logger.warn(`session ${run.id}: no video — ${videoError}`);
      }
    } else {
      videoError = 'No recording reached the server.';
    }
    await fs.rm(run.recordingPath, { force: true }).catch(() => undefined);

    const summary = await this.summarize(run);
    let requestId = run.featureRequestId;
    if (!requestId && summary?.request) {
      requestId = await this.fileRequest(
        run.id,
        run.scope,
        cleanSummary(summary.request.summary),
        summary.request.request.slice(0, REQUEST_MAX),
        null,
      ).catch(() => null);
    }
    await this.prisma.liveSession.update({
      where: { id: run.id },
      data: {
        status: video || run.transcript.length ? 'DONE' : 'FAILED',
        videoKey: video?.key ?? null,
        videoBytes: video?.bytes ?? null,
        videoMime: video ? 'video/mp4' : null,
        summary:
          summary?.summary ??
          (run.transcript.length ? null : 'Nothing was said in this session.'),
        featureRequestId: requestId,
        error: videoError?.slice(0, 512) ?? null,
      },
    });
    changeFeed.bump(run.customerId);
    this.logger.log(
      `session ${run.id} saved: video ${video ? `${Math.round(video.bytes / 1024)} kB` : 'none'}, request ${requestId ?? 'none'}`,
    );
  }

  private async makeVideo(
    run: LiveRun,
  ): Promise<{ key: string; bytes: number }> {
    const out = run.recordingPath.replace(/\.webm$/, '.mp4');
    try {
      await runFfmpeg(ffmpegArgs(run.recordingPath, out));
      const { size } = await fs.stat(out);
      if (!size) throw new Error('ffmpeg wrote an empty video');
      const key = liveVideoKey(run.customerId, run.id);
      await this.storage.putFile(key, out, 'video/mp4');
      return { key, bytes: size };
    } finally {
      await fs.rm(out, { force: true }).catch(() => undefined);
    }
  }

  private async summarize(run: LiveRun) {
    if (!run.transcript.some((l) => l.who === 'USER')) return null;
    const model =
      this.config.get<string>('OPENAI_ASSISTANT_MODEL')?.trim() || 'gpt-4.1';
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
            system: SUMMARY_SYSTEM,
            user: `${run.featureRequestId ? 'The agent already filed a request in this session — set "request" to null.\n\n' : ''}TRANSCRIPT\n${transcriptForSummary(run.transcript).slice(-60_000)}`,
            jsonSchema: {
              name: SUMMARY_SCHEMA.name,
              schema: SUMMARY_SCHEMA.schema as unknown as Record<
                string,
                unknown
              >,
            },
            temperature: 0.2,
            timeoutMs: 90_000,
          }),
      );
      return parseSummary(raw);
    } catch (err) {
      this.logger.warn(
        `session ${run.id}: no summary — ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /** Files (or, the second time in a session, updates) the session's request. */
  private async fileRequest(
    sessionId: number,
    scope: BookScope,
    summary: string,
    request: string,
    existing: number | null,
  ): Promise<number> {
    if (existing) {
      await this.prisma.featureRequest.update({
        where: { id: existing },
        data: {
          summary: summary || undefined,
          request: request || undefined,
        },
      });
      return existing;
    }
    const saved = await saveFeatureRequest(this.prisma, {
      scope,
      conversationId: null,
      channel: 'LIVE',
      messageId: null,
      request: request || summary,
      summary: summary || request,
    });
    await this.prisma.liveSession.update({
      where: { id: sessionId },
      data: { featureRequestId: saved.id },
    });
    return saved.id;
  }

  // ---- the customer's list ----------------------------------------------------------------

  async list(customerId: number): Promise<LiveSessionView[]> {
    const rows = await this.prisma.liveSession.findMany({
      where: { customerId },
      orderBy: { id: 'desc' },
      take: 100,
      include: {
        featureRequest: { select: { id: true, summary: true, status: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      startedAt: r.startedAt.toISOString(),
      endedAt: r.endedAt?.toISOString() ?? null,
      durationSec: r.durationSec,
      summary: r.summary,
      hasVideo: !!r.videoKey,
      voiceChannel: r.voiceChannel,
      request: r.featureRequest,
    }));
  }

  /** The transcript of one of the customer's own sessions. */
  async transcript(customerId: number, id: number) {
    const row = await this.prisma.liveSession.findFirst({
      where: { id, customerId },
      select: { transcript: true },
    });
    return parseTranscript(row?.transcript ?? null);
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
