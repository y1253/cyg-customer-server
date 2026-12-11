import { Logger } from '@nestjs/common';
import WebSocket from 'ws';
import type { BookScope } from '../bookkeeping/scope';
import {
  BOOK_STATUS_TOOL,
  BROWSER_TOOLS,
  COMMAND_TIMEOUT_MS,
  FRAME_RESEND_MS,
  LIVE_MAX_MINUTES,
  LIVE_WARN_BEFORE_MS,
  cleanFrame,
  cleanOptions,
  cleanPage,
  cleanPointer,
  contextNote,
  elementList,
  navigablePath,
  type PageSnapshot,
  type PointerState,
  type TranscriptLine,
} from './live.util';
import type { LivePhoneLine } from './live-phone';
import { LiveRecording } from './live-recording';

type Json = Record<string, unknown>;

/** A string field of a JSON event, else the fallback. */
const str = (v: unknown, fallback = ''): string =>
  typeof v === 'string' ? v : fallback;

/** What a run needs from the service (and the service from it), so it can be spec'd alone. */
export interface LiveRunHost {
  /** Sends a command to the customer's browser and waits for its answer. */
  command(run: LiveRun, action: Json, timeoutMs: number): Promise<Json | null>;
  /** Runs a non-browser tool (book_status, lookup_help, request_feature). */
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
 * 2026-12-11, `voice: 'PHONE'`: no WebRTC — the run opens its own Realtime websocket
 * (`?model=`, μ-law) and relays the audio of the phone call we placed (`LivePhoneLine`).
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
  /** step8: the requests the agent filed in this session, and when (seconds from the start). */
  readonly filed: Array<{
    id: number;
    t: number;
    type: 'BUG' | 'FEATURE';
    summary: string;
  }> = [];
  ending = false;

  private ws: WebSocket | null = null;
  private frame: string | null = null;
  private sentFrame: string | null = null;
  private sentFrameAt = 0;
  private responding = false;
  private wantResponse: Json | null = null;
  private timers: NodeJS.Timeout[] = [];
  readonly recording: LiveRecording;
  /** PHONE: the call's sid (set once placed) and its stream (set once answered). */
  callSid: string | null = null;
  phone: LivePhoneLine | null = null;
  /** PHONE: the customer's voice that arrived before the Realtime socket opened. */
  private early: string[] = [];

  constructor(
    readonly id: number,
    readonly customerId: number,
    readonly scope: BookScope,
    /** WEB: OpenAI's call id (the sideband joins it). PHONE: ''. */
    readonly callId: string,
    readonly model: string,
    readonly recordingPath: string,
    private readonly host: LiveRunHost,
    private readonly opening: string,
    readonly voice: 'WEB' | 'PHONE' = 'WEB',
  ) {
    this.recording = new LiveRecording(id, recordingPath);
  }

  /** Seconds since the start (the transcript's clock). */
  get elapsed(): number {
    return Math.round((Date.now() - this.startedAt) / 1000);
  }

  get hasRecording(): boolean {
    return this.recording.hasData;
  }

  /**
   * WEB: joins the call over the sideband. PHONE: opens the Realtime session itself and
   * sends `session` (μ-law) first; the greeting waits for the phone to be answered.
   */
  connect(
    key: string,
    connect?: (url: string, headers: Json) => WebSocket,
    session?: Json,
  ): void {
    const url =
      this.voice === 'PHONE'
        ? `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(this.model)}`
        : `wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(this.callId)}`;
    const headers = { Authorization: `Bearer ${key}` };
    this.ws = connect ? connect(url, headers) : new WebSocket(url, { headers });
    // The greeting waits for the browser's audio to connect (`greet`), else it is lost.
    this.ws.on('open', () => {
      if (session) this.send({ type: 'session.update', session });
      for (const audio of this.early.splice(0))
        this.send({ type: 'input_audio_buffer.append', audio });
      if (this.browserReady) this.greet();
      // A phone rings up to 30 s: only its answer (`attachPhone`) greets.
      else if (this.voice === 'WEB')
        this.timers.push(setTimeout(() => this.greet(), 8_000));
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

  // ---- the phone (PHONE) ---------------------------------------------------------------------

  /** The customer answered: their voice goes to OpenAI, and the agent says hello. */
  attachPhone(line: LivePhoneLine): void {
    this.phone = line;
    line.onAudio = (audio) => {
      if (this.ws?.readyState === WebSocket.OPEN)
        this.send({ type: 'input_audio_buffer.append', audio });
      else if (this.early.length < 500) this.early.push(audio);
    };
    this.greet();
  }

  // ---- from the browser ------------------------------------------------------------------

  private greeted = false;
  private browserReady = false;

  /**
   * The browser's WebRTC is connected (or 8 s passed): the agent says hello — knowing where
   * the book stands (`book_status`), so a first "what do I do now?" is about their book.
   */
  greet(): void {
    this.browserReady = true;
    if (this.greeted || this.ws?.readyState !== WebSocket.OPEN) return;
    this.greeted = true;
    void this.host
      .tool(this, BOOK_STATUS_TOOL.name, {})
      .catch(() => '')
      .then((status) => {
        this.addScreen(
          true,
          status
            ? `[Where their book stands now — from book_status, not spoken by the customer] ${status}`
            : '',
        );
        this.respond({ instructions: this.opening });
      });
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
    this.recording.write(chunk);
  }

  /** The browser sent its last chunk (or it is gone): close the file. */
  endRecording(): Promise<void> {
    return this.recording.end();
  }

  /** Waits for the last chunk at most `RECORDING_GRACE_MS`, then closes the file. */
  waitForRecording(): Promise<void> {
    return this.recording.waitForEnd();
  }

  // ---- the call ----------------------------------------------------------------------------

  /** Ends the sideband (the browser closes its own peer connection) and the phone stream. */
  close(): void {
    this.ending = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.phone?.close();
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
      case 'response.output_audio.delta':
      case 'response.audio.delta':
        // PHONE: the agent's voice goes down the call (WEB: WebRTC carries it).
        if (typeof ev.delta === 'string') this.phone?.play(ev.delta);
        return;
      case 'input_audio_buffer.speech_started':
        // Barge-in on the phone: stop what is playing (OpenAI cancels the answer itself).
        this.phone?.clear();
        return;
      case 'input_audio_buffer.committed':
        // The customer finished a turn: show the screen, then answer.
        this.addScreen();
        this.respond();
        return;
      case 'conversation.item.input_audio_transcription.completed':
        if (typeof ev.transcript === 'string') this.note('USER', ev.transcript);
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
        const answer = await this.host.command(
          this,
          { action: name, ...args },
          COMMAND_TIMEOUT_MS,
        );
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
    const notices = Array.isArray(answer.notices)
      ? answer.notices.filter((n): n is string => typeof n === 'string')
      : [];
    if (answer.ok) {
      this.note(
        'ACTION',
        `${name}${label ? ` ${label}` : ''}${typeof answer.path === 'string' ? ` → ${answer.path}` : ''}${notices.length ? ` — the page says: ${notices.join(' / ')}` : ''}`,
      );
    } else {
      this.note('ACTION', `${name} not done: ${str(answer.error, 'refused')}`);
    }
    // 2026-12-08 part 3: navigate / click / type_text hand back the page as it is now, so the
    // agent never needs a stale id (or a see_screen round trip) for its next step.
    const { page: rawPage, options, ...rest } = answer;
    const out: Json = { ...rest, notices };
    const fresh = cleanPage(rawPage);
    if (fresh) {
      this.page = fresh;
      out.page = fresh.path;
      out.elements = elementList(fresh);
    }
    const picks = cleanOptions(options);
    if (picks) out.options = picks;
    return JSON.stringify(out);
  }
}
