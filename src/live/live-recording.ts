import { Logger } from '@nestjs/common';
import { createWriteStream, type WriteStream } from 'fs';

/** The largest recording kept (a 30-minute tab capture is ~200 MB). */
export const RECORDING_MAX_BYTES = 800 * 1024 * 1024;
/** How long the end waits for the browser's last recording chunk. */
export const RECORDING_GRACE_MS = 15_000;

/**
 * The browser's recording of one session, written to disk as it arrives (webm chunks over
 * the live websocket, in order). Shared by live assistance (`LiveRun`) and the bug button's
 * screen recordings (2026-12-09, no AI).
 */
export class LiveRecording {
  private readonly logger = new Logger('LiveRecording');
  private stream: WriteStream | null = null;
  private bytes = 0;
  /** 2026-12-11: when the browser said `rec-start` — the video's zero, for a call's audio. */
  startedAt: number | null = null;
  private closed: Promise<void> | null = null;
  private done!: () => void;
  /** Resolves on the browser's `rec-end` (or when the file is closed). */
  readonly ended: Promise<void>;

  constructor(
    readonly sessionId: number,
    readonly path: string,
  ) {
    this.ended = new Promise<void>((resolve) => {
      this.done = resolve;
    });
  }

  /** The browser started recording (its first `rec-start`). */
  markStart(): void {
    this.startedAt ??= Date.now();
  }

  get hasData(): boolean {
    return this.bytes > 0;
  }

  /** One chunk of the browser's recording (webm), in order. */
  write(chunk: Buffer): void {
    if (this.closed || this.bytes + chunk.length > RECORDING_MAX_BYTES) return;
    if (!this.stream) {
      this.stream = createWriteStream(this.path);
      this.stream.on('error', (err) =>
        this.logger.warn(`session ${this.sessionId} recording: ${err.message}`),
      );
    }
    this.stream.write(chunk);
    this.bytes += chunk.length;
  }

  /** The browser sent its last chunk (or it is gone): close the file. */
  end(): Promise<void> {
    if (!this.closed) {
      const stream = this.stream;
      this.closed = stream
        ? new Promise<void>((resolve) => stream.end(() => resolve()))
        : Promise.resolve();
      void this.closed.then(() => this.done());
    }
    return this.closed;
  }

  /** Waits for the last chunk at most `RECORDING_GRACE_MS`, then closes the file. */
  async waitForEnd(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.ended,
      new Promise((r) => {
        timer = setTimeout(r, RECORDING_GRACE_MS);
      }),
    ]);
    clearTimeout(timer);
    await this.end();
  }
}
