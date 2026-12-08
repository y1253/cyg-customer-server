import { Logger } from '@nestjs/common';
import { createWriteStream, type WriteStream } from 'fs';
import WebSocket from 'ws';
import type { BookScope } from '../bookkeeping/scope';
import {
  BROWSER_TOOLS,
  CLICK_TOOL,
  CONFIRM_TIMEOUT_MS,
  COMMAND_TIMEOUT_MS,
  FRAME_RESEND_MS,
  LIVE_MAX_MINUTES,
  LIVE_WARN_BEFORE_MS,
  TYPE_TEXT_TOOL,
  cleanFrame,
  cleanPage,
  cleanPointer,
  contextNote,
  elementList,
  navigablePath,
  type PageSnapshot,
  type PointerState,
  type TranscriptLine,
} from './live.util';

/** The largest recording kept (a 30-minute tab capture is ~200 MB). */
const RECORDING_MAX_BYTES = 800 * 1024 * 1024;
/** How long the end waits for the browser's last recording chunk. */
const RECORDING_GRACE_MS = 15_000;

type Json = Record<string, unknown>;

/** A string field of a JSON event, else the fallback. */
const str = (v: unknown, fallback = ''): string =>
  typeof v === 'string' ? v : fallback;

/** What a run needs from the service (and the service from it), so it can be spec'd alone. */
export interface LiveRunHost {
  /** Sends a command to the customer's browser and waits for its answer. */
  command(run: LiveRun, action: Json, timeoutMs: number): Promise<Json | null>;
  /** The customer answered a pending click / typing by voice. */
  confirm(run: LiveRun, yes: boolean): void;
  /** Runs a non-browser tool (lookup_help, request_feature). */
  tool(run: LiveRun, name: string, args: Json): Promise<string>;
  /** Records one Realtime response's / transcription's usage. */
  usage(run: LiveRun, kind: 'realtime' | 'transcribe', usage: unknown): void;
  /** The run ended (the sideband closed, a timeout, end_session, a stop). */
  ended(run: LiveRun, reason: string): void;
}

/**
 * One live session on the server: the SIDEBAND websocket into the customer's OpenAI Realtime
 * call (the browser carries the audio over WebRTC), the transcript, what the browser last
 * showed (page, pointer, picture) and the recording being written to disk.
 *
 * Each turn: OpenAI commits what the customer said (`create_response: false`), the run adds
 * the screen as it is now (`contextNote` + the picture when it changed) and only then asks
 * for the answer, so "this button here" is answered about what their mouse is on.
 */
export class LiveRun {
  readonly logger = new Logger(`LiveRun`);
  readonly startedAt = Date.now();
  readonly transcript: TranscriptLine[] = [];
  page: PageSnapshot | null = null;
  pointer: PointerState | null = null;
  featureRequestId: number | null = null;
  ending = false;

  private ws: WebSocket | null = null;
  private frame: string | null = null;
  private sentFrame: string | null = null;
  private sentFrameAt = 0;
  private responding = false;
  private wantResponse: Json | null = null;
  private timers: NodeJS.Timeout[] = [];
  private recording: WriteStream | null = null;
  private recordingBytes = 0;
  private recordingClosed: Promise<void> | null = null;
  private recordingDone!: () => void;
  readonly recordingEnded: Promise<void>;

  constructor(
    readonly id: number,
    readonly customerId: number,
    readonly scope: BookScope,
    readonly callId: string,
    readonly model: string,
    readonly recordingPath: string,
    private readonly host: LiveRunHost,
    private readonly opening: string,
  ) {
    this.recordingEnded = new Promise<void>((resolve) => {
      this.recordingDone = resolve;
    });
  }

  /** Seconds since the start (the transcript's clock). */
  get elapsed(): number {
    return Math.round((Date.now() - this.startedAt) / 1000);
  }

  get hasRecording(): boolean {
    return this.recordingBytes > 0;
  }

  /** Joins the call over the sideband. */
  connect(
    key: string,
    connect?: (url: string, headers: Json) => WebSocket,
  ): void {
    const url = `wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(this.callId)}`;
    const headers = { Authorization: `Bearer ${key}` };
    this.ws = connect ? connect(url, headers) : new WebSocket(url, { headers });
    // The greeting waits for the browser's audio to connect (`greet`), else it is lost.
    this.ws.on('open', () => {
      if (this.browserReady) this.greet();
      else this.timers.push(setTimeout(() => this.greet(), 8_000));
    });
    this.ws.on('message', (raw) => {
      void this.onEvent(String(raw as Buffer)).catch((err: unknown) =>
        this.logger.warn(
          `session ${this.id}: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    });
    this.ws.on('close', () => this.host.ended(this, 'the call ended'));
    this.ws.on('error', (err) => {
      this.logger.warn(`session ${this.id} sideband: ${err.message}`);
    });
    const max = LIVE_MAX_MINUTES * 60_000;
    this.timers.push(
      setTimeout(
        () =>
          this.respond({
            instructions:
              'Tell the customer, briefly, that the live session ends in two minutes, and offer to file what they asked for now.',
          }),
        max - LIVE_WARN_BEFORE_MS,
      ),
      setTimeout(() => this.host.ended(this, 'time limit'), max),
    );
  }

  // ---- from the browser ------------------------------------------------------------------

  /** A click / typing is waiting for the customer's yes. */
  private confirming = false;
  private greeted = false;
  private browserReady = false;

  /** The browser's WebRTC is connected (or 8 s passed): the agent says hello. */
  greet(): void {
    this.browserReady = true;
    if (this.greeted || this.ws?.readyState !== WebSocket.OPEN) return;
    this.greeted = true;
    this.addScreen(true);
    this.respond({ instructions: this.opening });
  }

  onPointer(raw: unknown): void {
    const p = cleanPointer(raw);
    if (p) this.pointer = p;
  }

  onPage(raw: unknown): void {
    const p = cleanPage(raw);
    if (p) this.page = p;
  }

  onFrame(raw: unknown): void {
    const f = cleanFrame(raw);
    if (f) this.frame = f;
  }

  /** One chunk of the browser's recording (webm), in order. */
  onRecording(chunk: Buffer): void {
    if (
      this.recordingClosed ||
      this.recordingBytes + chunk.length > RECORDING_MAX_BYTES
    )
      return;
    if (!this.recording) {
      this.recording = createWriteStream(this.recordingPath);
      this.recording.on('error', (err) =>
        this.logger.warn(`session ${this.id} recording: ${err.message}`),
      );
    }
    this.recording.write(chunk);
    this.recordingBytes += chunk.length;
  }

  /** The browser sent its last chunk (or it is gone): close the file. */
  endRecording(): Promise<void> {
    if (!this.recordingClosed) {
      const stream = this.recording;
      this.recordingClosed = stream
        ? new Promise<void>((resolve) => stream.end(() => resolve()))
        : Promise.resolve();
      void this.recordingClosed.then(() => this.recordingDone());
    }
    return this.recordingClosed;
  }

  /** Waits for the last chunk at most `RECORDING_GRACE_MS`, then closes the file. */
  async waitForRecording(): Promise<void> {
    await Promise.race([
      this.recordingEnded,
      new Promise((r) => setTimeout(r, RECORDING_GRACE_MS)),
    ]);
    await this.endRecording();
  }

  // ---- the call ----------------------------------------------------------------------------

  /** Ends the sideband (the browser closes its own peer connection). */
  close(): void {
    this.ending = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    try {
      this.ws?.close();
    } catch {
      // already closed
    }
  }

  note(who: TranscriptLine['who'], text: string): void {
    const t = text.trim();
    if (t)
      this.transcript.push({ t: this.elapsed, who, text: t.slice(0, 2000) });
  }

  private send(ev: Json): void {
    if (this.ws?.readyState === WebSocket.OPEN)
      this.ws.send(JSON.stringify(ev));
  }

  /** Asks for an answer now, or right after the one being spoken. */
  private respond(response: Json = {}): void {
    if (this.ending) return;
    if (this.responding) {
      this.wantResponse = response;
      return;
    }
    this.responding = true;
    this.send({ type: 'response.create', response });
  }

  /** The screen as it is now, added to the conversation before an answer. */
  private addScreen(force = false, extra = ''): void {
    const note = [extra, contextNote(this.page, this.pointer)]
      .filter(Boolean)
      .join('\n');
    const content: Json[] = [];
    if (note) content.push({ type: 'input_text', text: note });
    const fresh =
      this.frame &&
      (force ||
        this.frame !== this.sentFrame ||
        Date.now() - this.sentFrameAt > FRAME_RESEND_MS);
    if (fresh && this.frame) {
      content.push({ type: 'input_image', image_url: this.frame });
      this.sentFrame = this.frame;
      this.sentFrameAt = Date.now();
    }
    if (!content.length) return;
    this.send({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content },
    });
  }

  private async onEvent(text: string): Promise<void> {
    let ev: Json & { type?: string };
    try {
      ev = JSON.parse(text) as typeof ev;
    } catch {
      return;
    }
    switch (ev.type) {
      case 'input_audio_buffer.committed':
        // The customer finished a turn: show the screen, then answer.
        this.addScreen();
        this.respond();
        return;
      case 'conversation.item.input_audio_transcription.completed':
        if (typeof ev.transcript === 'string') {
          this.note('USER', ev.transcript);
          const answer = this.confirming ? spokenAnswer(ev.transcript) : null;
          if (answer !== null) this.host.confirm(this, answer);
        }
        this.host.usage(this, 'transcribe', ev.usage);
        return;
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        if (typeof ev.transcript === 'string')
          this.note('AGENT', ev.transcript);
        return;
      case 'response.created':
        this.responding = true;
        return;
      case 'response.done': {
        this.responding = false;
        const response = ev.response as Json | undefined;
        this.host.usage(this, 'realtime', response?.usage);
        const next = this.wantResponse;
        this.wantResponse = null;
        if (next) this.respond(next);
        return;
      }
      case 'response.function_call_arguments.done':
        await this.runTool(
          str(ev.name),
          str(ev.arguments, '{}'),
          str(ev.call_id),
        );
        return;
      case 'error': {
        const err = ev.error as Json | undefined;
        const msg = str(err?.message, 'error');
        // A response asked for while one is still running is retried after it.
        if (/active response/i.test(msg)) return;
        this.logger.warn(`session ${this.id} OpenAI: ${msg}`);
        return;
      }
      default:
        return;
    }
  }

  private async runTool(
    name: string,
    rawArgs: string,
    callId: string,
  ): Promise<void> {
    let args: Json = {};
    try {
      args = (JSON.parse(rawArgs || '{}') as Json) ?? {};
    } catch {
      // keep {}
    }
    let output: string;
    let picture = false;
    try {
      if (name === 'navigate' && !navigablePath(args.path)) {
        output = JSON.stringify({
          error: 'Only a page of the dashboard (/dashboard/…).',
        });
      } else if (BROWSER_TOOLS.has(name)) {
        const asks = name === CLICK_TOOL.name || name === TYPE_TEXT_TOOL.name;
        this.confirming = asks;
        const answer = await this.host
          .command(
            this,
            { action: name, ...args },
            asks ? CONFIRM_TIMEOUT_MS : COMMAND_TIMEOUT_MS,
          )
          .finally(() => {
            this.confirming = false;
          });
        output = this.browserOutput(name, answer);
        picture = name === 'see_screen' && !!answer?.ok;
      } else if (name === 'end_session') {
        output = JSON.stringify({ ok: true });
        this.note('ACTION', 'ended the session');
        setTimeout(() => this.host.ended(this, 'the agent ended it'), 6_000);
      } else {
        output = await this.host.tool(this, name, args);
      }
    } catch (err) {
      output = JSON.stringify({
        error: err instanceof Error ? err.message : String(err),
      });
    }
    this.send({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output },
    });
    if (picture)
      this.addScreen(true, 'The picture of the screen you asked for:');
    this.respond();
  }

  /** The browser's answer to a command, as the agent reads it (and the transcript's line). */
  private browserOutput(name: string, answer: Json | null): string {
    if (!answer) {
      this.note('ACTION', `${name}: the browser did not answer`);
      return JSON.stringify({
        error:
          'The customer’s browser did not answer. The tab may be in the background.',
      });
    }
    if (name === 'see_screen') {
      this.onPage(answer.page);
      this.onPointer(answer.pointer);
      this.onFrame(answer.frame);
      const page = this.page;
      return JSON.stringify({
        ok: true,
        page: page?.path ?? null,
        title: page?.title ?? null,
        pointer: contextNote(null, this.pointer) || null,
        elements: page ? elementList(page) : '',
      });
    }
    const label = typeof answer.label === 'string' ? answer.label : '';
    if (answer.ok) {
      this.note(
        'ACTION',
        `${name}${label ? ` ${label}` : ''}${typeof answer.path === 'string' ? ` → ${answer.path}` : ''}`,
      );
    } else {
      this.note('ACTION', `${name} not done: ${str(answer.error, 'refused')}`);
    }
    return JSON.stringify(answer);
  }
}

/** A spoken yes / no to the assistant's "may I click?" (English and French), else null. */
export function spokenAnswer(text: string): boolean | null {
  const t = ` ${text
    .toLowerCase()
    .replace(/[^\p{L}'-]+/gu, ' ')
    .trim()} `;
  // Whole words only ("book" is not "ok", "passe" is not "pas").
  const has = (words: string[]) => words.some((w) => t.includes(` ${w} `));
  if (
    has([
      'no',
      'nope',
      "don't",
      'do not',
      'stop',
      'wait',
      'non',
      'pas',
      'arrête',
      'arrete',
      'attends',
    ])
  )
    return false;
  if (
    has([
      'yes',
      'yeah',
      'yep',
      'sure',
      'ok',
      'okay',
      'go ahead',
      'do it',
      'please do',
      'oui',
      'ouais',
      'vas-y',
      'allez-y',
      "d'accord",
    ])
  )
    return true;
  return null;
}
