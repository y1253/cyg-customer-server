import { promises as fs } from 'fs';
import type WebSocket from 'ws';
import { MuLawTrack, muLawStereoWav } from '../voice/voice.util';
import type { CallAudio } from './live.util';

type Json = Record<string, unknown>;

/**
 * 2026-12-11: one phone call beside a shared screen — SignalWire's `<Connect><Stream>`
 * websocket (`/api/live/phone`). Live assistance relays the customer's voice to OpenAI and
 * plays the agent's back (`play`, `clear` on barge-in); a screen recording only listens.
 * Both sides are kept as μ-law tracks on one clock and written as a stereo WAV
 * (left = customer, right = agent) that is muxed into the session's video.
 */
export class LivePhoneLine {
  /** The first `start` event: the token SignalWire carried, the call. */
  onStart: (token: string | null, callSid: string | null) => void = () =>
    undefined;
  /** One chunk of the customer's voice (base64 μ-law), as it arrives. */
  onAudio: (payload: string) => void = () => undefined;
  /** The stream ended (they hung up, or we did). */
  onStop: () => void = () => undefined;

  streamSid: string | null = null;
  callSid: string | null = null;
  /** When the first sample arrived (ms) — the WAV's zero. */
  startedAt: number | null = null;
  private readonly customer = new MuLawTrack();
  private readonly agent = new MuLawTrack();
  private stopped = false;

  constructor(private readonly ws: WebSocket) {
    ws.on('message', (raw, isBinary) => {
      if (!isBinary) this.onMessage(String(raw as Buffer));
    });
    ws.on('close', () => this.stop());
    ws.on('error', () => undefined);
  }

  get open(): boolean {
    return !this.stopped && this.ws.readyState === 1;
  }

  onMessage(text: string): void {
    let msg: {
      event?: string;
      streamSid?: string;
      start?: {
        streamSid?: string;
        callSid?: string;
        customParameters?: Record<string, string>;
      };
      media?: { payload?: string; track?: string };
    };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }
    switch (msg.event) {
      case 'start': {
        if (this.startedAt !== null) return;
        this.startedAt = Date.now();
        this.streamSid = msg.start?.streamSid ?? msg.streamSid ?? null;
        this.callSid = msg.start?.callSid ?? null;
        this.onStart(msg.start?.customParameters?.token ?? null, this.callSid);
        return;
      }
      case 'media': {
        const payload = msg.media?.payload;
        if (!payload || this.startedAt === null) return;
        if (msg.media?.track && msg.media.track !== 'inbound') return;
        this.customer.writeAt(
          this.customer.samples,
          Buffer.from(payload, 'base64'),
        );
        this.onAudio(payload);
        return;
      }
      case 'stop':
        this.stop();
        return;
      default:
        return;
    }
  }

  /** The agent's voice (base64 μ-law) to the phone, kept in the WAV where it is heard. */
  play(delta: string): void {
    if (!this.open) return;
    this.agent.writeAt(
      Math.max(this.customer.samples, this.agent.samples),
      Buffer.from(delta, 'base64'),
    );
    this.send({
      event: 'media',
      streamSid: this.streamSid,
      media: { payload: delta },
    });
  }

  /** Barge-in: stop what is playing on the phone. */
  clear(): void {
    if (this.open) this.send({ event: 'clear', streamSid: this.streamSid });
  }

  /** Ends the stream from our side (the call itself is hung up by the service). */
  close(): void {
    try {
      this.ws.close();
    } catch {
      // already closed
    }
    this.stop();
  }

  private stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.onStop();
  }

  private send(msg: Json): void {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  /** Seconds of call audio kept (μ-law 8 kHz). */
  get seconds(): number {
    return Math.max(this.customer.samples, this.agent.samples) / 8000;
  }

  /**
   * Writes the call as a WAV next to the recording and says where it starts in it
   * (`recordingStartedAt` = the browser's `rec-start`). Null when nothing was heard.
   */
  async writeWav(
    path: string,
    recordingStartedAt: number | null,
  ): Promise<CallAudio | null> {
    const len = Math.max(this.customer.samples, this.agent.samples);
    if (!len || this.startedAt === null) return null;
    await fs.writeFile(
      path,
      muLawStereoWav(this.customer.toBuffer(len), this.agent.toBuffer(len)),
    );
    const zero = recordingStartedAt ?? this.startedAt;
    return { path, offsetSec: (this.startedAt - zero) / 1000 };
  }
}
