import { Logger } from '@nestjs/common';
import type { AiConversation, Prospect } from '@prisma/client';
import WebSocket from 'ws';
import { withAiUsage } from '../ai/ai-usage.context';
import type { AiUsageService } from '../ai-usage/ai-usage.service';
import type { AgentAction, AssistantTools } from '../assistant/assistant-tools';
import { toolsFor } from '../assistant/assistant-tools';
import type { AssistantService } from '../assistant/assistant.service';
import { bookOptions } from '../assistant/book-switch';
import { scopeOf, type BookScope } from '../bookkeeping/scope';
import { fillLinks, type LinkBook } from '../assistant/links.util';
import type { SignalWireClient } from '../messaging/signalwire.client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  OFFER_SIGNUP_TOOL,
  SEND_SUBSCRIBE_LINK_TOOL,
  TEXT_CALLER_TOOL,
  salesOpening,
} from '../sales/sales-prompt';
import type { SalesService } from '../sales/sales.service';
import type { SubscriptionService } from '../billing/subscription.service';
import type { LockedCustomer } from '../sales/sales-prompt';
import type { SupportCallsClient } from './support-calls.client';
import { liveCalls, type LiveCall } from './live-calls';
import type { VoiceCallsService, VoiceSettings } from './voice-calls.service';
import {
  DEFAULT_REALTIME_MODEL,
  MuLawTrack,
  REALTIME_TRANSCRIBE_MODEL,
  RT,
  muLawStereoWav,
  languageName,
  realtimeSession,
  thirdPartyInstructions,
  END_CALL_TOOL,
  parseEndCall,
  type VoiceTokenClaims,
} from './voice.util';

/** What a session needs from the app (passed in by `VoiceGateway`). */
export interface VoiceDeps {
  prisma: PrismaService;
  calls: VoiceCallsService;
  assistant: AssistantService;
  tools: AssistantTools;
  signalwire: SignalWireClient;
  /** step12: AI cost tracking (absent in the spec). */
  usage?: AiUsageService;
  /** step12f: the AI salesperson for a PROSPECT call (absent in the spec). */
  sales?: SalesService;
  /** step11: the internal app's AI support line (absent in the spec). */
  support?: SupportCallsClient;
  /** 2026-11-25: plan / trial (absent in the spec = no limits). */
  subscriptions?: SubscriptionService;
  openaiKey: string | null;
  model: string | null;
  /** Opens the Realtime socket — injectable so the spec can hand in a fake. */
  connect?: (url: string, headers: Record<string, string>) => WebSocket;
}

const REALTIME_URL = 'wss://api.openai.com/v1/realtime';

type Obj = Record<string, unknown>;

/** A WebSocket frame as text (it may arrive as a Buffer, an ArrayBuffer or fragments). */
function rawText(raw: WebSocket.RawData): string {
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  return Buffer.from(raw).toString('utf8');
}
const has = (list: readonly string[], type: string) => list.includes(type);

/** The SignalWire mark placed after the goodbye; the call ends when it is echoed. */
const END_MARK = 'end_call';
/** Hang up anyway this long after end_call, if the mark never comes back. */
const END_FALLBACK_MS = 12_000;

/** How often a statement re-read on a call is checked, and for how long at most. */
const WATCH_EVERY_MS = 15_000;
const WATCH_FOR_MS = 20 * 60_000;

/** `retry_statement`'s statementId argument. */
function statementIdOf(args: string): number | null {
  return idArg(args, 'statementId');
}

/** A positive integer argument of a tool call, or null. */
function idArg(args: string, key: string): number | null {
  try {
    const v = Number((JSON.parse(args) as Record<string, unknown>)[key]);
    return Number.isInteger(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/**
 * step8 (2026-11-11, the Logistics call a5a09d6d): the AI said "I'm going to look up the
 * transaction for cheque 00011 now" and called NO tool — the caller sat in silence for three
 * minutes ("took very long, my friend"). A turn that announces an action it did not take is
 * found here, and the model is told once to act or say it can't. Pure.
 */
export function promisedAction(said: string): boolean {
  const t = said.toLowerCase().replace(/’/g, "'");
  if (!t.trim() || /\?\s*$/.test(t.trim())) return false;
  return /\b(let me|i'm going to|i am going to|i'll (now |go ahead and |just )?(look|find|search|check|attach|match|pull|split|move|fix|read|go|get|do|start)|i will (now )?(look|find|search|check|attach|match|pull|split|fix)|one moment|just a moment|give me a (moment|second)|let's (go ahead and )?(find|look|search|check|attach|match))\b/.test(
    t,
  );
}

/** The note that makes the model keep a promise it just made (`promisedAction`). */
export const KEEP_PROMISE_NOTE =
  '[System note, not from the caller] You just told the caller you would do something, but you called no tool, so nothing is happening and they are waiting in silence. Do it NOW with the right tool call — or, if no tool can do it, say so plainly in one sentence.';

/** One document cut from the same image as a re-read file, for `attachmentDoneNote`. */
export interface FileFamilyMember {
  id: number;
  status: string;
  chequeNumber: string | null;
  amount: number | null;
  /** The transaction it is attached to ("CHQ#00015-… −1448.80"), or null. */
  transaction: string | null;
}

/** step2: the note the model gets when a file re-read on this call is finished. Pure. */
export function attachmentDoneNote(
  attachmentId: number,
  row: {
    status: string;
    error: string | null;
    matchNote: string | null;
    filename: string;
  },
  /** step8: the file itself + every document cut from the same image, with what each got. */
  family: readonly FileFamilyMember[] = [],
): string {
  const head = `[System note, not from the caller] The file you re-read on this call (#${attachmentId}, "${row.filename}") is finished:`;
  if (family.length > 1) {
    const lines = family.map(
      (m) =>
        `- #${m.id}${m.chequeNumber ? ` cheque ${m.chequeNumber}` : ''}${m.amount != null ? ` $${m.amount.toFixed(2)}` : ''}: ` +
        (m.transaction
          ? `attached to ${m.transaction}`
          : `${m.status.toLowerCase()}, not attached`),
    );
    return (
      `${head} it held ${family.length} documents, now ${family.length} separate files:\n${lines.join('\n')}\n` +
      'Tell the caller exactly this, briefly — the number of files above, never another. The attached ones are ALREADY on the right transactions: never move them unless the caller says one is wrong. Only the ones not attached still need a transaction (use their ids above).'
    );
  }
  if (row.status === 'MATCHED') {
    return `${head} it was read and attached to a transaction (get_attachment ${attachmentId} says which). Tell the caller now, briefly.`;
  }
  if (row.status === 'DOCUMENT') {
    return `${head} it was read as a document, not a payment, so it is kept but not attached. Tell the caller now, briefly.`;
  }
  return (
    `${head} ${row.status === 'FAILED' ? 'it could not be read' : 'it was read but not matched'}` +
    ` (${row.matchNote ?? row.error ?? 'no reason given'}). Tell the caller now, briefly, and offer to attach it to the right transaction.`
  );
}

/** The note the model gets when a statement re-read on this call is finished. Pure. */
export function statementDoneNote(
  statementId: number,
  row: {
    status: string;
    error: string | null;
    filename: string;
    verification?: string | null;
    openingBalance?: number | null;
    closingBalance?: number | null;
  },
): string {
  const head = `[System note, not from the caller] The statement you re-read on this call (#${statementId}, "${row.filename}") is finished:`;
  const money = (n: number | null | undefined) =>
    n == null ? 'not read' : `$${n.toFixed(2)}`;
  const balances = `opening ${money(row.openingBalance)}, closing ${money(row.closingBalance)}`;
  if (row.status === 'DONE' && row.verification === 'VERIFIED') {
    return `${head} it was read and matches the bank's own figures (${balances}) — its transactions are in the books. Tell the caller now, briefly.`;
  }
  // 2026-11-11: "now matches the bank's totals" was said of #280, read with no closing.
  if (row.status === 'DONE') {
    return (
      `${head} it was read and its transactions are in the books, but they could NOT be checked against the bank's figures (${balances}). ` +
      'Tell the caller now, briefly and exactly that — never say it matches or is fixed. If they read you a balance that is "not read" above, offer to read it again with that figure in the note.'
    );
  }
  return (
    `${head} it still could not be read (${row.status}). The reason: ${row.error ?? 'unknown'}. ` +
    'Tell the caller now, briefly and plainly. Do not promise a review or a timeline you cannot see.'
  );
}

/** What the AI says while a tool runs, when it went to the tool without a word. */
const FILLER =
  'Say only a few natural words to show you are on it, like "Okay, let me check that for you" ' +
  'or "One sec, let me pull that up" — nothing else, no answer yet.';

/**
 * step12: ONE phone call between a customer and the AI — the bridge between SignalWire's
 * media stream (μ-law 8 kHz over this server's WebSocket) and OpenAI Realtime, with the
 * agent being the SAME agent as the chat:
 *
 * - `instructions` = `AssistantService.promptFor(conversation)` (rules, book, style VOICE),
 *   `tools` = `toolsFor('VOICE')` run through `AssistantTools.run` on the conversation's
 *   book (so it can search, file, rename… and `send_text` a link),
 * - every sentence is saved as an `AiMessage` (channel VOICE) — the call is in the same
 *   history as texts and the Assistant tab,
 * - the caller can interrupt (barge-in: SignalWire `clear`; OpenAI cancels the answer itself).
 *
 * Never throws out of a socket handler: a failure ends the call politely and is logged.
 */
export class VoiceSession implements LiveCall {
  private readonly logger = new Logger(VoiceSession.name);
  private openai: WebSocket | null = null;
  private streamSid: string | null = null;
  private callSid: string | null = null;
  private claims: VoiceTokenClaims | null = null;
  private conversation: AiConversation | null = null;
  /** step12f: a PROSPECT call — the caller has no account; no conversation, no books. */
  private prospect: Prospect | null = null;
  /** step11: a COMPANY_SUPPORT call — everything but the sound is the internal API's. */
  private support = false;
  /** Its transcript lines, sent one after the other so they stay in order. */
  private supportSaid: Promise<void> = Promise.resolve();
  /** 2026-11-25: a customer whose plan is not active — the salesperson, no books. */
  private locked: LockedCustomer | null = null;
  private startedAt = 0;
  /** step12: the Realtime model, for cost tracking. */
  private model = DEFAULT_REALTIME_MODEL;
  private settings: VoiceSettings | null = null;
  private recordingSid: string | null = null;
  /** The customer's last saved sentence — the "message" a tool's action belongs to. */
  private lastUserMessageId: number | null = null;
  private turnActions: AgentAction[] = [];
  /** step12: links get_link issued on this call; `send_text` swaps the placeholders back. */
  private readonly links: LinkBook = new Map();
  private turnTouched: number[] = [];
  private turnWarning: string | null = null;
  private responding = false;
  /** A `response.create` was sent and its `response.created` has not come back yet. */
  private requested = false;
  /** step12h: notes from outside the call (a text, the strong AI) waiting for a quiet moment. */
  private readonly notes: string[] = [];
  private toolOutputsPending = false;
  /** The current response has put audio on the line (a tool call after it is not silent). */
  private spoke = false;
  /** A tool call came with nothing said: speak a short "let me check" while it runs. */
  private fillerWanted = false;
  /** step8: the current response called a tool / what it said — for `promisedAction`. */
  private responseHadTool = false;
  private responseSaid = '';
  /** step8: the model was already reminded to keep its promise since the caller last spoke. */
  private promiseNudged = false;
  /** Tool calls run one after another, without holding up the audio events. */
  private tools: Promise<void> = Promise.resolve();
  private toolsRunning = 0;
  private closed = false;
  private timer: NodeJS.Timeout | null = null;
  /** end_call ran: hang up once the goodbye has played; no new answers meanwhile. */
  private ending = false;
  private endMarkSent = false;
  /** Statements re-read on this call, watched so the AI can say when they are done. */
  private readonly watched = new Map<number, NodeJS.Timeout>();
  /** step2: files re-read on this call (`reread_attachment`), watched the same way. */
  private readonly watchedFiles = new Map<number, NodeJS.Timeout>();
  /** Fallback recording when SignalWire would not record: left = caller, right = AI. */
  private readonly caller = new MuLawTrack();
  private readonly ai = new MuLawTrack();
  /** Queue of SignalWire audio that arrived before OpenAI was ready. */
  private early: string[] = [];

  constructor(
    private readonly ws: WebSocket,
    private readonly deps: VoiceDeps,
  ) {
    ws.on('message', (raw) => {
      void this.onSignalWire(rawText(raw)).catch((err: unknown) =>
        this.fail(err),
      );
    });
    ws.on('close', () => void this.finish());
    ws.on('error', () => void this.finish());
  }

  // ---- SignalWire side ------------------------------------------------------------------

  private async onSignalWire(text: string): Promise<void> {
    let msg: {
      event?: string;
      start?: {
        streamSid?: string;
        callSid?: string;
        customParameters?: Record<string, string>;
      };
      streamSid?: string;
      media?: { payload?: string; track?: string };
      mark?: { name?: string };
    };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }
    switch (msg.event) {
      case 'start':
        await this.start(msg.start ?? {}, msg.streamSid);
        return;
      case 'media': {
        const payload = msg.media?.payload;
        if (!payload) return;
        if (msg.media?.track && msg.media.track !== 'inbound') return;
        this.caller.writeAt(
          this.caller.samples,
          Buffer.from(payload, 'base64'),
        );
        if (this.openai?.readyState === WebSocket.OPEN) {
          this.sendOpenAi({
            type: 'input_audio_buffer.append',
            audio: payload,
          });
        } else if (this.early.length < 500) {
          this.early.push(payload);
        }
        return;
      }
      case 'mark':
        // SignalWire plays our audio, then echoes the mark: the goodbye has been heard.
        if (this.ending && msg.mark?.name === END_MARK) this.close();
        return;
      case 'stop':
        this.close();
        return;
    }
  }

  private async start(
    start: {
      streamSid?: string;
      callSid?: string;
      customParameters?: Record<string, string>;
    },
    fallbackStreamSid?: string,
  ): Promise<void> {
    this.streamSid = start.streamSid ?? fallbackStreamSid ?? null;
    this.callSid = start.callSid ?? null;
    const claims = this.deps.calls.verify(start.customParameters?.token);
    if (!claims || !this.callSid) {
      this.logger.warn(
        `stream refused: ${claims ? 'no call sid' : 'bad token'}`,
      );
      this.close();
      return;
    }
    this.claims = claims;
    this.startedAt = Date.now();
    if (claims.purpose === 'PROSPECT') return this.startProspect();
    if (claims.purpose === 'COMPANY_SUPPORT') return this.startSupport();
    const customer = await this.deps.prisma.customer.findFirst({
      where: { id: claims.sub, deletedAt: null },
      select: { name: true },
    });
    if (!customer) return this.close();
    this.settings = await this.deps.calls.settings();
    this.conversation = await this.deps.calls.conversationFor(claims);
    await this.deps.calls.started(claims, this.conversation, this.callSid);
    // step12h: the strong AI's result for a complaint made on this call reaches it live.
    if (claims.purpose !== 'THIRD_PARTY') {
      liveCalls.addConversation(this.conversation.id, this);
    }
    this.logger.log(
      `call ${this.callSid} ${claims.dir} customer ${claims.sub} (${claims.purpose ?? 'INBOUND'}) connected`,
    );
    // SignalWire records a call we placed (Record=true); an incoming one is recorded now.
    if (claims.dir === 'INBOUND') {
      this.recordingSid = await this.deps.signalwire.startRecording(
        this.callSid,
      );
    }
    // 2026-11-25: a plan that is not active → the salesperson asks them to subscribe; a
    // free trial's call ends with its minutes (never longer than the usual maximum).
    let minutes = this.settings.maxMinutes;
    const subs = this.deps.subscriptions;
    if (subs && claims.purpose !== 'THIRD_PARTY') {
      const state = await subs.state(claims.sub).catch(() => null);
      if (state && !state.active) {
        this.locked = { name: customer.name, reason: state.reason };
      } else if (state) {
        const left = await subs.callMinutesLeft(claims.sub).catch(() => null);
        if (left !== null) minutes = Math.max(1, Math.min(minutes, left));
      }
    }
    this.timer = setTimeout(
      () => void this.hangUp('max length'),
      minutes * 60_000,
    );

    const over = await this.deps.assistant.isOverLimit(claims.sub);
    if (!this.deps.openaiKey || over) {
      this.logger.warn(
        `call ${this.callSid}: AI not available (${over ? 'daily limit' : 'no key'})`,
      );
      // Without the AI there is nothing to say: end the call (the customer can text instead).
      return this.hangUp(over ? 'daily limit' : 'no OpenAI key');
    }
    await this.openRealtime(customer.name);
  }

  /**
   * step12f: a phone with no account called — the AI salesperson. Not recorded, no
   * `AiCall` (it needs a customer): the transcript is `ProspectMessage` rows and the cost
   * a `CommCall` with no customer.
   */
  private async startProspect(): Promise<void> {
    const claims = this.claims!;
    const sales = this.deps.sales;
    if (!sales) return this.close();
    this.settings = await this.deps.calls.settings();
    this.prospect = await sales.touch(claims.peer, 'CALL');
    this.startedAt = Date.now();
    this.deps.calls.prospectStarted(this.callSid!, claims);
    this.logger.log(
      `call ${this.callSid} INBOUND prospect ${this.prospect.id} connected`,
    );
    this.timer = setTimeout(
      () => void this.hangUp('max length'),
      this.settings.maxMinutes * 60_000,
    );
    const ok =
      !!this.deps.openaiKey &&
      (await sales.enabled()) &&
      sales.takeCall(this.prospect.phoneE164);
    if (!ok) return this.hangUp('salesperson not available');
    // step12h: a text they send to this number while on the phone reaches this call.
    liveCalls.addProspect(this.prospect.phoneE164, this);
    const model = this.deps.model || DEFAULT_REALTIME_MODEL;
    this.model = model;
    const language = languageName(this.settings.language);
    const instructions = await sales.prompt(this.prospect, 'CALL', {
      language,
      maxMinutes: this.settings.maxMinutes,
    });
    this.connectRealtime(
      model,
      instructions,
      [OFFER_SIGNUP_TOOL, TEXT_CALLER_TOOL],
      salesOpening(language),
    );
  }

  /** step11: a company's owner called the AI support line. Not recorded; no customer, no books here. */
  private async startSupport(): Promise<void> {
    const support = this.deps.support;
    const callSid = this.callSid!;
    if (!support) return this.close();
    this.support = true;
    this.settings = await this.deps.calls.settings();
    this.deps.calls.prospectStarted(callSid, this.claims!);
    this.timer = setTimeout(
      () => void this.hangUp('max length'),
      this.settings.maxMinutes * 60_000,
    );
    if (!this.deps.openaiKey) return this.hangUp('no OpenAI key');
    const call = await support.start(callSid).catch((err: unknown) => {
      this.fail(err);
      return null;
    });
    if (!call) return this.hangUp('the internal API did not answer');
    // They hung up meanwhile: no Realtime session for nobody.
    if (this.closed) return;
    this.logger.log(`call ${callSid} INBOUND company support connected`);
    this.model = this.deps.model || DEFAULT_REALTIME_MODEL;
    const language = languageName(this.settings.language);
    this.connectRealtime(
      this.model,
      `${call.instructions}\nSpeak ${language} unless they speak another language in whole sentences. Phone lines are noisy: when what you heard is unclear, ask once, briefly, to repeat.`,
      call.tools,
      `In ${language}: ${call.opening}`,
    );
  }

  private saveSupport(who: 'OWNER' | 'AI', said: string): void {
    const callSid = this.callSid!;
    this.supportSaid = this.supportSaid
      .then(() => this.deps.support!.said(callSid, who, said))
      .catch((err: unknown) => this.fail(err));
  }

  // ---- OpenAI side --------------------------------------------------------------------

  private async openRealtime(customerName: string): Promise<void> {
    const conversation = this.conversation!;
    const claims = this.claims!;
    const model = this.deps.model || DEFAULT_REALTIME_MODEL;
    this.model = model;
    // 2026-11-25: a customer with no active plan gets the salesperson (subscribe link).
    if (this.locked && this.deps.sales) {
      const language = languageName(this.settings!.language);
      const prompt = await this.deps.sales.lockedPrompt(this.locked, 'CALL', {
        language,
        maxMinutes: this.settings!.maxMinutes,
      });
      this.connectRealtime(
        model,
        prompt,
        [SEND_SUBSCRIBE_LINK_TOOL],
        `In ${language}: greet ${customerName.trim().split(/\s+/)[0] || 'them'} warmly as CYG Finance's assistant and ask how you can help.`,
      );
      return;
    }
    // step12c: a call to someone else for the customer knows only the message.
    const thirdParty = claims.purpose === 'THIRD_PARTY';
    const instructions = thirdParty
      ? thirdPartyInstructions({
          customerName,
          personName: claims.contactName ?? null,
          message: claims.script ?? '',
          language: languageName(this.settings!.language),
          maxMinutes: this.settings!.maxMinutes,
        })
      : await this.deps.assistant.promptFor(conversation, {
          note: await this.callNote(customerName),
          // step2: a "Call me" from a statement's / attachment's chat — the call knows it.
          about: claims.about ?? null,
        });
    this.connectRealtime(
      model,
      instructions,
      thirdParty ? [END_CALL_TOOL] : toolsFor('VOICE'),
      this.opening(customerName, claims),
    );
  }

  /** Opens the Realtime socket with this prompt and tools; the AI speaks `opening` first. */
  private connectRealtime(
    model: string,
    instructions: string,
    tools: Parameters<typeof realtimeSession>[0]['tools'],
    opening: string,
  ): void {
    const url = `${REALTIME_URL}?model=${encodeURIComponent(model)}`;
    const headers = { Authorization: `Bearer ${this.deps.openaiKey}` };
    this.openai = this.deps.connect
      ? this.deps.connect(url, headers)
      : new WebSocket(url, { headers });
    this.openai.on('open', () => {
      this.sendOpenAi(
        realtimeSession({
          model,
          instructions,
          voice: this.settings!.voice,
          tools,
        }),
      );
      for (const p of this.early.splice(0)) {
        this.sendOpenAi({ type: 'input_audio_buffer.append', audio: p });
      }
      // The AI speaks first: the greeting, or the scheduled message.
      this.createResponse({ instructions: opening });
    });
    this.openai.on('message', (raw) => {
      void this.onOpenAi(rawText(raw)).catch((err: unknown) => this.fail(err));
    });
    this.openai.on('close', () => this.close());
    this.openai.on('error', (err) => this.fail(err));
  }

  /** What the agent is told about THIS call, on top of its usual prompt. */
  private async callNote(customerName: string): Promise<string> {
    const claims = this.claims!;
    const lines = [
      `THIS IS A PHONE CALL with ${customerName} (${claims.peer}).`,
      claims.dir === 'INBOUND'
        ? 'They called our number.'
        : claims.purpose === 'REQUESTED'
          ? 'We called them because they asked us to (what about is below); help them with it, then answer their questions.'
          : claims.purpose === 'REQUEST_UPDATE'
            ? 'We called them with an update on a bug report or feature request they made (the message is below); say it, then answer their questions.'
            : 'We called them to deliver a scheduled message; after it, answer their questions.',
      `The call ends after ${this.settings!.maxMinutes} minutes.`,
      // ⚠️ "Switch at once" switched to Hebrew over a garbled noise transcribed as a foreign
      // word (2026-10-28): a phone line's noise transcribes as fragments of any language.
      `Speak ${languageName(this.settings!.language)} by default. If the caller asks you to ` +
        'speak another language, or clearly speaks whole sentences in one, switch to it and keep ' +
        'using it for the rest of the call, texts you send with send_text included. Never switch ' +
        'because of a single word or a short, unclear fragment.',
      'Phone lines are noisy: when what you heard is unclear, only a word or two, or sounds like ' +
        'noise, say nothing about its content — at most ask once, briefly, to repeat. Never answer a ' +
        'guess. When you have asked a question, wait for the answer; never fill a silence with more talk.',
      'Never promise what no tool did: no "staff / a specialist will review it", no "in a few business ' +
        'days", no "I\'ll let you know" — unless a tool result or a note on this call says it will happen.',
    ];
    const conversation = this.conversation!;
    if (!conversation.bookChosen) {
      const options = await bookOptions(
        this.deps.prisma,
        conversation.customerId,
      );
      if (options.length > 1) {
        lines.push(
          `They have several books: ${options.map((o, i) => `${i + 1} ${o.name}`).join(', ')}. ` +
            'Before working on their books, ask which one and call switch_book.',
        );
      }
    }
    return lines.join(' ');
  }

  /** The instruction for the first thing the AI says. */
  private opening(customerName: string, claims: VoiceTokenClaims): string {
    const first = customerName.trim().split(/\s+/)[0] || 'there';
    const lang = languageName(this.settings!.language);
    if (claims.purpose === 'THIRD_PARTY') {
      return (
        `In ${lang}: say hello${claims.contactName ? ` to ${claims.contactName}` : ''}, that you are ` +
        `CYG Finance's AI assistant calling for ${customerName.trim() || 'a client'}, and pass on the message.`
      );
    }
    if (claims.dir === 'OUTBOUND' && claims.script) {
      return (
        `In ${lang}: greet ${first} briefly as CYG Finance's assistant, then pass on this message ` +
        `in your own words, as you would say it on the phone (never read it out like a quote): ` +
        `${claims.script} — then ask if they have any questions.`
      );
    }
    const greeting = this.settings!.greeting;
    return greeting
      ? `In ${lang} (translate it if it is written in another language), greet them along these ` +
          `lines, naturally (use their first name, ${first}, if it fits): ${greeting}`
      : `In ${lang}: greet ${first} by first name as CYG Finance's assistant and ask how you can help with their books.`;
  }

  private async onOpenAi(text: string): Promise<void> {
    let ev: Record<string, unknown> & { type?: string };
    try {
      ev = JSON.parse(text) as typeof ev;
    } catch {
      return;
    }
    const type = ev.type ?? '';
    if (has(RT.audioDelta, type)) {
      const delta = typeof ev.delta === 'string' ? ev.delta : null;
      if (!delta) return;
      this.spoke = true;
      this.ai.writeAt(
        Math.max(this.caller.samples, this.ai.samples),
        Buffer.from(delta, 'base64'),
      );
      this.sendSignalWire({
        event: 'media',
        streamSid: this.streamSid,
        media: { payload: delta },
      });
    } else if (has(RT.speechStarted, type)) {
      // Barge-in: stop what is playing on the phone. OpenAI cancels the answer itself
      // (`interrupt_response: true`); a second `response.cancel` from here raced it and
      // logged "Cancellation failed: no active response found" dozens of times a call.
      this.sendSignalWire({ event: 'clear', streamSid: this.streamSid });
    } else if (has(RT.responseCreated, type)) {
      if (this.ending) {
        // The other end (a voicemail menu, a "Hello?") must not start a new answer.
        this.sendOpenAi({ type: 'response.cancel' });
        return;
      }
      this.responding = true;
      this.requested = false;
      this.spoke = false;
      this.responseHadTool = false;
      this.responseSaid = '';
    } else if (has(RT.responseDone, type)) {
      this.responding = false;
      if (this.ending) this.sendEndMark();
      this.recordUsage(
        this.model,
        'realtime',
        (ev.response as Obj | undefined)?.usage,
      );
      if (this.fillerWanted && this.toolsRunning > 0) {
        // The model went straight to a tool without a word: never leave the caller in silence.
        this.fillerWanted = false;
        this.createResponse({ instructions: FILLER, tool_choice: 'none' });
        return;
      }
      this.fillerWanted = false;
      this.answerToolsIfReady();
      this.keepPromise();
      this.flushNotes();
    } else if (has(RT.userText, type)) {
      this.promiseNudged = false;
      this.recordUsage(REALTIME_TRANSCRIBE_MODEL, 'transcribe', ev.usage);
      const said =
        typeof ev.transcript === 'string' ? ev.transcript.trim() : '';
      if (said && this.support) this.saveSupport('OWNER', said);
      else if (said && this.prospect) {
        await this.deps.sales!.save(
          this.prospect.id,
          'CALL',
          'USER',
          said,
          this.callSid,
        );
      } else if (said && this.conversation) {
        const m = await this.deps.assistant.save(
          this.conversation,
          'USER',
          said,
        );
        this.lastUserMessageId = m.id;
      }
    } else if (has(RT.assistantText, type)) {
      const said =
        typeof ev.transcript === 'string' ? ev.transcript.trim() : '';
      if (said && this.support) this.saveSupport('AI', said);
      else if (said && this.prospect) {
        await this.deps.sales!.save(
          this.prospect.id,
          'CALL',
          'ASSISTANT',
          said,
          this.callSid,
        );
      } else if (said && this.conversation) await this.saveAssistant(said);
      if (said) this.responseSaid += ` ${said}`;
    } else if (has(RT.toolCall, type)) {
      this.responseHadTool = true;
      if (!this.spoke) this.fillerWanted = true;
      this.toolsRunning++;
      this.tools = this.tools
        .then(() => this.runTool(ev))
        .catch((err: unknown) =>
          this.logger.warn(`call ${this.callSid}: tool failed: ${String(err)}`),
        )
        .finally(() => {
          this.toolsRunning--;
          this.answerToolsIfReady();
          this.flushNotes();
        });
    } else if (has(RT.error, type)) {
      const err = ev.error as { message?: string } | undefined;
      // A refused response.create never gets its response.created.
      if (/active response/i.test(err?.message ?? '')) this.requested = false;
      this.logger.warn(
        `call ${this.callSid}: realtime error: ${err?.message ?? text.slice(0, 200)}`,
      );
    }
  }

  /** Every tool result is in and nothing is speaking: the model answers from them. */
  /**
   * end_call: let the goodbye play out, then hang up. The audio is sent ahead of playback,
   * so the end is a SignalWire `mark` placed after it (echoed once played), with a timer in
   * case the mark never comes back.
   */
  private endCall(): void {
    if (this.ending) return;
    this.ending = true;
    if (!this.responding) this.sendEndMark();
    setTimeout(() => this.close(), END_FALLBACK_MS).unref?.();
  }

  private sendEndMark(): void {
    if (this.endMarkSent) return;
    this.endMarkSent = true;
    this.sendSignalWire({
      event: 'mark',
      streamSid: this.streamSid,
      mark: { name: END_MARK },
    });
  }

  /** step8: a turn that promised an action and called no tool gets ONE reminder. */
  private keepPromise(): void {
    if (
      this.responseHadTool ||
      this.promiseNudged ||
      this.prospect ||
      this.ending ||
      this.toolsRunning > 0 ||
      this.toolOutputsPending ||
      this.watched.size > 0 ||
      this.watchedFiles.size > 0 ||
      !promisedAction(this.responseSaid)
    ) {
      return;
    }
    this.promiseNudged = true;
    this.logger.log(
      `call ${this.callSid}: promised an action without a tool — reminding the model`,
    );
    this.inject(KEEP_PROMISE_NOTE);
  }

  private answerToolsIfReady(): void {
    if (this.ending) return;
    if (this.responding || this.toolsRunning > 0 || !this.toolOutputsPending) {
      return;
    }
    this.toolOutputsPending = false;
    this.createResponse();
  }

  private createResponse(response?: Obj): void {
    this.requested = true;
    this.sendOpenAi({
      type: 'response.create',
      ...(response && { response }),
    });
  }

  /**
   * step12h (`LiveCall`): a note from outside the call — a text the caller just sent, the
   * strong AI's result. Given to the model as a message it answers at once, but never while
   * it is speaking or waiting on a tool ("Conversation already has an active response").
   */
  inject(note: string): void {
    if (this.closed) return;
    this.notes.push(note);
    this.flushNotes();
  }

  private flushNotes(): void {
    if (
      !this.notes.length ||
      this.responding ||
      this.requested ||
      this.toolsRunning > 0 ||
      this.toolOutputsPending ||
      this.openai?.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    this.sendOpenAi({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: this.notes.splice(0).join('\n') },
        ],
      },
    });
    this.createResponse();
  }

  /** step12: one Realtime response's / transcription's usage → this customer's VOICE cost. */
  private recordUsage(
    model: string,
    kind: 'realtime' | 'transcribe',
    usage: unknown,
  ): void {
    if (!usage) return;
    if (this.support) {
      this.deps.usage?.recordFor(
        { customerId: null, bookId: null, companyId: null, feature: 'VOICE' },
        model,
        kind,
        usage,
        0,
      );
      return;
    }
    if (this.prospect) {
      this.deps.usage?.recordFor(
        { customerId: null, bookId: null, companyId: null, feature: 'SALES' },
        model,
        kind,
        usage,
        0,
      );
      return;
    }
    const c = this.conversation;
    if (!c) return;
    this.deps.usage?.recordFor(
      {
        customerId: c.customerId,
        bookId: c.bookId,
        companyId: c.companyId,
        feature: 'VOICE',
      },
      model,
      kind,
      usage,
      0,
    );
  }

  /** One tool call from the model, run exactly as the chat would, its result handed back. */
  private async runTool(ev: Record<string, unknown>): Promise<void> {
    const callId = typeof ev.call_id === 'string' ? ev.call_id : '';
    const name = typeof ev.name === 'string' ? ev.name : '';
    const args = typeof ev.arguments === 'string' ? ev.arguments : '{}';
    if (this.support) {
      const output = await this.deps
        .support!.tool(this.callSid!, name, args)
        .catch((err: unknown) => {
          this.fail(err);
          return 'That did not work just now. Nothing was looked up or changed.';
        });
      this.sendOpenAi({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: callId, output },
      });
      this.toolOutputsPending = true;
      return;
    }
    if (this.prospect) {
      // step12f: the sign-up text, asked for on the call; step12h: any text to the caller.
      const output =
        name === OFFER_SIGNUP_TOOL.name
          ? await this.deps.sales!.offerOnCall(
              this.prospect.id,
              this.claims?.to,
            )
          : name === TEXT_CALLER_TOOL.name
            ? await this.deps.sales!.textOnCall(
                this.prospect.id,
                this.claims?.to,
                this.callSid,
                args,
              )
            : `Unknown tool ${name}.`;
      this.sendOpenAi({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: callId, output },
      });
      this.toolOutputsPending = true;
      return;
    }
    if (this.locked) {
      const output =
        name === SEND_SUBSCRIBE_LINK_TOOL.name && this.claims
          ? await this.deps.sales!.subscribeLinkOnCall(
              this.claims.sub,
              this.claims.peer,
              this.claims.to,
            )
          : `Unknown tool ${name}.`;
      this.sendOpenAi({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: callId, output },
      });
      this.toolOutputsPending = true;
      return;
    }
    if (name === END_CALL_TOOL.name && this.claims?.purpose === 'THIRD_PARTY') {
      const ended = parseEndCall(args);
      if (ended && this.callSid) {
        this.deps.calls.notePersonOutcome(this.callSid, ended);
      }
      this.logger.log(
        `call ${this.callSid}: end_call ${ended?.outcome ?? '(bad arguments)'}`,
      );
      this.sendOpenAi({
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: callId,
          output: 'The call is ending. Say nothing more.',
        },
      });
      // No `toolOutputsPending`: the model must not answer this.
      this.endCall();
      return;
    }
    const conversation = await this.freshConversation();
    const scope = scopeOf(conversation);
    const outcome = await withAiUsage({ ...scope, feature: 'VOICE' }, () =>
      this.deps.tools.run(name, args, {
        scope,
        messageId: this.lastUserMessageId,
        conversation,
        links: this.links,
      }),
    );
    if (outcome.action) this.turnActions.push(outcome.action);
    if (name === 'retry_statement' && outcome.action?.ok) {
      this.watchStatement(scope, statementIdOf(args));
    }
    if (
      (name === 'reread_attachment' || name === 'retry_attachment') &&
      outcome.action?.ok
    ) {
      this.watchAttachment(scope, idArg(args, 'attachmentId'));
    }
    if (outcome.warning) this.turnWarning = outcome.warning;
    if (outcome.attachmentId) this.turnTouched.push(outcome.attachmentId);
    this.sendOpenAi({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: outcome.content,
      },
    });
    this.toolOutputsPending = true;
  }

  /**
   * After `retry_statement` the AI used to say "I'll let you know when it's done" and could
   * not: nothing told it (Madam recovery's call, 2026-10-28 — the caller asked three times).
   * Now the statement is checked every `WATCH_EVERY_MS` while the call is up, and when it is
   * read the result is handed to the model as a note (`inject`), which says it out loud.
   */
  private watchStatement(scope: BookScope, statementId: number | null): void {
    if (!statementId || this.closed || this.watched.has(statementId)) return;
    const started = Date.now();
    const tick = async (): Promise<void> => {
      if (this.closed) return this.unwatch(statementId);
      const row = await this.deps.prisma.bankStatement.findFirst({
        where: {
          id: statementId,
          customerId: scope.customerId,
          bookId: scope.bookId,
          deletedAt: null,
        },
        select: {
          status: true,
          error: true,
          filename: true,
          verification: true,
          openingBalance: true,
          closingBalance: true,
        },
      });
      if (!row) return this.unwatch(statementId);
      if (row.status === 'PENDING' || row.status === 'PROCESSING') {
        if (Date.now() - started > WATCH_FOR_MS) this.unwatch(statementId);
        return;
      }
      this.unwatch(statementId);
      this.inject(
        statementDoneNote(statementId, {
          ...row,
          openingBalance:
            row.openingBalance === null ? null : Number(row.openingBalance),
          closingBalance:
            row.closingBalance === null ? null : Number(row.closingBalance),
        }),
      );
    };
    this.watched.set(
      statementId,
      setInterval(() => {
        void tick().catch((err: unknown) => {
          this.logger.warn(
            `call ${this.callSid}: statement #${statementId} watch failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          this.unwatch(statementId);
        });
      }, WATCH_EVERY_MS),
    );
  }

  private unwatch(statementId: number): void {
    const t = this.watched.get(statementId);
    if (t) clearInterval(t);
    this.watched.delete(statementId);
  }

  /** step8: a re-read file and every document cut from the same image, with what each got. */
  private async fileFamily(
    scope: BookScope,
    attachmentId: number,
  ): Promise<FileFamilyMember[]> {
    const rows = await this.deps.prisma.transactionAttachment.findMany({
      where: {
        customerId: scope.customerId,
        bookId: scope.bookId,
        deletedAt: null,
        OR: [
          { id: attachmentId },
          { sourceRef: { startsWith: `doc:${attachmentId}:` } },
        ],
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        status: true,
        extracted: true,
        transaction: { select: { description: true, amount: true } },
      },
    });
    return rows.map((r) => {
      const e = (r.extracted ?? {}) as Record<string, unknown>;
      const num = e.checkNumber ?? e.chequeNumber;
      const total = Number(e.total ?? e.amount);
      return {
        id: r.id,
        status: r.status,
        chequeNumber: typeof num === 'string' && num ? num : null,
        amount: Number.isFinite(total) && total ? total : null,
        transaction: r.transaction
          ? `${r.transaction.description} ${Number(r.transaction.amount).toFixed(2)}`
          : null,
      };
    });
  }

  /** step2: like `watchStatement`, for a file read again on this call. */
  private watchAttachment(scope: BookScope, attachmentId: number | null): void {
    if (!attachmentId || this.closed || this.watchedFiles.has(attachmentId))
      return;
    const started = Date.now();
    const stop = () => {
      const t = this.watchedFiles.get(attachmentId);
      if (t) clearInterval(t);
      this.watchedFiles.delete(attachmentId);
    };
    const tick = async (): Promise<void> => {
      if (this.closed) return stop();
      const row = await this.deps.prisma.transactionAttachment.findFirst({
        where: {
          id: attachmentId,
          customerId: scope.customerId,
          bookId: scope.bookId,
          deletedAt: null,
        },
        select: { status: true, error: true, matchNote: true, filename: true },
      });
      if (!row) return stop();
      if (row.status === 'PENDING' || row.status === 'PROCESSING') {
        if (Date.now() - started > WATCH_FOR_MS) stop();
        return;
      }
      stop();
      this.inject(
        attachmentDoneNote(
          attachmentId,
          row,
          await this.fileFamily(scope, attachmentId),
        ),
      );
    };
    this.watchedFiles.set(
      attachmentId,
      setInterval(() => {
        void tick().catch((err: unknown) => {
          this.logger.warn(
            `call ${this.callSid}: attachment #${attachmentId} watch failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          stop();
        });
      }, WATCH_EVERY_MS),
    );
  }

  /** The AI's sentence, with what it changed while answering. */
  private async saveAssistant(said: string): Promise<void> {
    const conversation = await this.freshConversation();
    await this.deps.assistant.save(
      conversation,
      'ASSISTANT',
      fillLinks(said, this.links),
      {
        actions: this.turnActions,
        warning: this.turnWarning,
        actedOn: this.turnTouched,
      },
    );
    this.turnActions = [];
    this.turnTouched = [];
    this.turnWarning = null;
  }

  /** `switch_book` may have moved the conversation to another book mid-call. */
  private async freshConversation(): Promise<AiConversation> {
    const id = this.conversation!.id;
    const fresh = await this.deps.prisma.aiConversation.findUnique({
      where: { id },
    });
    if (fresh) this.conversation = fresh;
    return this.conversation!;
  }

  // ---- plumbing ---------------------------------------------------------------------

  private sendOpenAi(event: unknown): void {
    if (this.openai?.readyState === WebSocket.OPEN) {
      this.openai.send(JSON.stringify(event));
    }
  }

  private sendSignalWire(event: unknown): void {
    if (this.ws.readyState === WebSocket.OPEN)
      this.ws.send(JSON.stringify(event));
  }

  private async hangUp(reason: string): Promise<void> {
    this.logger.log(`call ${this.callSid}: hanging up (${reason})`);
    if (this.callSid) await this.deps.signalwire.hangup(this.callSid);
    this.close();
  }

  private fail(err: unknown): void {
    this.logger.error(
      `call ${this.callSid ?? '?'} FAILED: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  private close(): void {
    if (this.openai && this.openai.readyState <= WebSocket.OPEN)
      this.openai.close();
    if (this.ws.readyState <= WebSocket.OPEN) this.ws.close();
  }

  /** Once, when either side goes away: the call's row is finished. */
  private async finish(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    liveCalls.remove(this);
    if (this.timer) clearTimeout(this.timer);
    for (const id of [...this.watched.keys()]) this.unwatch(id);
    for (const t of this.watchedFiles.values()) clearInterval(t);
    this.watchedFiles.clear();
    this.close();
    if (!this.callSid || !this.claims) return;
    if (this.support) {
      const seconds = Math.round((Date.now() - this.startedAt) / 1000);
      this.deps.calls.prospectEnded(this.callSid, seconds);
      await this.supportSaid;
      await this.deps
        .support!.ended(this.callSid, seconds)
        .catch((err: unknown) => this.fail(err));
      this.logger.log(`call ${this.callSid} ended`);
      return;
    }
    if (this.prospect) {
      this.deps.calls.prospectEnded(
        this.callSid,
        Math.round((Date.now() - this.startedAt) / 1000),
      );
      this.logger.log(`call ${this.callSid} ended`);
      return;
    }
    // A tool that ran just before the hang-up is still recorded under the call.
    if (this.conversation && this.turnActions.length) {
      await this.saveAssistant('(The call ended here.)').catch((err: unknown) =>
        this.fail(err),
      );
    }
    // A call we placed is recorded by SignalWire anyway; an incoming one whose recording
    // could not be started keeps the bridge's own copy.
    const needWav = this.claims.dir === 'INBOUND' && !this.recordingSid;
    const len = Math.max(this.caller.samples, this.ai.samples);
    await this.deps.calls
      .ended(this.callSid, {
        recordingSid: this.recordingSid,
        wav:
          needWav && len > 0
            ? muLawStereoWav(this.caller.toBuffer(len), this.ai.toBuffer(len))
            : null,
      })
      .catch((err: unknown) => this.fail(err));
    // step2: a call asked for from a statement's / attachment's chat — its words go there.
    if (this.claims.about && this.conversation) {
      await this.deps.assistant
        .copyCallToChat(
          this.claims.about,
          this.conversation.id,
          this.claims.sub,
          new Date(this.startedAt - 2000),
        )
        .catch((err: unknown) => this.fail(err));
    }
    this.logger.log(`call ${this.callSid} ended`);
  }
}
