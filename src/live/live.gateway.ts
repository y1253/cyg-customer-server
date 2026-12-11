import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  CUSTOMER_TOKEN_TYPE,
  CustomerAuthService,
  type CustomerJwtPayload,
} from '../customer-auth/customer-auth.service';
import { LivePhoneLine } from './live-phone';
import { LiveService, type LiveSocket } from './live.service';
import { LIVE_PHONE_PATH, LIVE_WS_PATH } from './live.util';

/** A socket that has not said who it is by then is closed. */
const AUTH_TIMEOUT_MS = 10_000;
/** Pictures of the tab and recording chunks are the biggest frames. */
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/**
 * 2026-12-08: the customer site's own websocket (`/api/live/ws`), opened by every dashboard
 * page as soon as it loads. Attached in `main.ts` like `VoiceGateway` (`noServer`, raw
 * `upgrade`, one path). The first frame is `{type: 'auth', token}` — the customer's JWT,
 * checked like `CustomerJwtStrategy` (a browser cannot set headers on a websocket, and a
 * token in the URL would land in nginx's log). It carries live assistance: the pointer,
 * pictures of the tab, the recording, and the agent's commands back.
 *
 * 2026-12-11: also SignalWire's media stream of a session's phone call (`/api/live/phone`);
 * who may stream is decided by the token in its `start` event (`LiveService.phoneStarted`).
 */
@Injectable()
export class LiveGateway implements OnModuleDestroy {
  private readonly logger = new Logger(LiveGateway.name);
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
  });
  private readonly phones = new WebSocketServer({ noServer: true });
  private ping: NodeJS.Timeout | null = null;

  constructor(
    private readonly live: LiveService,
    private readonly auth: CustomerAuthService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  attach(server: Server): void {
    server.on(
      'upgrade',
      (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const path = (req.url ?? '').split('?')[0];
        if (path === LIVE_PHONE_PATH) {
          this.phones.handleUpgrade(req, socket, head, (ws) =>
            this.acceptPhone(ws),
          );
          return;
        }
        if (path !== LIVE_WS_PATH) return;
        this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
      },
    );
    // nginx closes a quiet socket after 10 minutes; a ping keeps an idle dashboard open.
    this.ping = setInterval(() => {
      for (const c of this.wss.clients) c.ping();
    }, 30_000);
    this.logger.log(`live socket on ${LIVE_WS_PATH}`);
  }

  /** A phone stream: closed unless its `start` event comes in time with a session's token. */
  private acceptPhone(ws: WebSocket): void {
    const line = new LivePhoneLine(ws);
    const timer = setTimeout(() => {
      if (line.startedAt === null) line.close();
    }, AUTH_TIMEOUT_MS);
    line.onStart = (token) => {
      clearTimeout(timer);
      this.live.phoneStarted(line, token);
    };
  }

  private accept(ws: WebSocket): void {
    let client: LiveSocket | null = null;
    const timer = setTimeout(() => {
      if (!client) ws.close(4001, 'auth');
    }, AUTH_TIMEOUT_MS);

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (client) this.live.onBinary(client, toBuffer(data));
        return;
      }
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(toBuffer(data).toString('utf8')) as Record<
          string,
          unknown
        >;
      } catch {
        return;
      }
      if (!client) {
        if (msg.type !== 'auth') return;
        void this.verify(msg.token).then((customerId) => {
          if (customerId === null || ws.readyState !== ws.OPEN) {
            ws.close(4001, 'auth');
            return;
          }
          clearTimeout(timer);
          client = { ws, customerId, recordingFor: null };
          this.live.addSocket(client);
          ws.send(JSON.stringify({ type: 'ready' }));
        });
        return;
      }
      this.live.onMessage(client, msg);
    });
    ws.on('close', () => {
      clearTimeout(timer);
      if (client) this.live.removeSocket(client);
    });
    ws.on('error', () => undefined);
  }

  /** The customer a token belongs to — the same checks as `CustomerJwtStrategy`. */
  private async verify(token: unknown): Promise<number | null> {
    if (typeof token !== 'string' || !token) return null;
    try {
      const payload = await this.jwt.verifyAsync<Partial<CustomerJwtPayload>>(
        token,
        {
          secret: this.config.getOrThrow<string>('CUSTOMER_JWT_SECRET'),
        },
      );
      if (
        payload.typ !== CUSTOMER_TOKEN_TYPE ||
        typeof payload.sub !== 'number'
      )
        return null;
      const customer = await this.auth.findActive(payload.sub);
      if (!customer) return null;
      if (
        customer.passwordChangedAt &&
        (payload.iat ?? 0) <
          Math.floor(customer.passwordChangedAt.getTime() / 1000)
      )
        return null;
      return customer.id;
    } catch {
      return null;
    }
  }

  onModuleDestroy(): void {
    if (this.ping) clearInterval(this.ping);
    for (const c of this.wss.clients) c.terminate();
    for (const c of this.phones.clients) c.terminate();
    this.wss.close();
    this.phones.close();
  }
}

function toBuffer(data: Buffer | ArrayBuffer | Buffer[]): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}
