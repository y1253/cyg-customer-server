import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

/** The claim on this API's calls to the internal API (`system-mail/*`, `customer-inbox/welcome`). */
export const CUSTOMER_SYSTEM_TOKEN_TYPE = 'customer-system';

/**
 * Which of our addresses a message goes out from (step11, 2026-12-24): NOTIFICATION =
 * no-reply@email.cygfinance.com (codes, the contact-form notice — mail to it is dropped),
 * AGENT = agent@email.cygfinance.com (the AI's mail; a customer's reply comes back to the
 * AI). The internal API owns the actual addresses (`NOTIFICATION_ADDRESS`, `CUSTOMER_ALIAS`).
 */
export type MailKind = 'NOTIFICATION' | 'AGENT';

export interface MailMessage {
  /** Default NOTIFICATION. */
  kind?: MailKind;
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Where a reply goes — the visitor, not our own address. */
  replyTo?: string;
  /** Display name on From; default "CYG Finance". */
  fromName?: string;
  /** step11b: files to attach (the monthly financial report PDF). */
  attachments?: Array<{
    filename: string;
    content: Buffer;
    contentType?: string;
  }>;
}

/**
 * Every email this API sends — the signup / password / email-change codes, the contact form,
 * the AI's emails, schedules, billing notices. Since step11 (2026-12-24) it is NOT sent from
 * here: it is handed to the INTERNAL API (`POST ${INTERNAL_API_URL}/system-mail/send`), which
 * sends it through SendGrid from our own domain, so all system mail leaves from one place.
 * The Gmail SMTP app password is gone. Authenticated with a 2-minute `customer-system` JWT on
 * the shared `CUSTOMER_JWT_SECRET`. Throws on any failure, like the old SMTP send.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private readonly config: ConfigService) {}

  /** Configured at all? `false` means every send will throw. */
  get configured(): boolean {
    return !!this.secret();
  }

  async send(opts: MailMessage): Promise<void> {
    if (!this.configured) throw new Error('CUSTOMER_JWT_SECRET is not set');
    const kind = opts.kind ?? 'NOTIFICATION';
    const form = new FormData();
    form.append('kind', kind);
    form.append('to', opts.to);
    form.append('subject', opts.subject);
    form.append('text', opts.text);
    if (opts.html) form.append('html', opts.html);
    if (opts.replyTo) form.append('replyTo', opts.replyTo);
    form.append('fromName', opts.fromName ?? 'CYG Finance');
    for (const a of opts.attachments ?? [])
      form.append(
        'files',
        new Blob([new Uint8Array(a.content)], {
          type: a.contentType || 'application/octet-stream',
        }),
        a.filename,
      );
    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(`${this.base()}/system-mail/send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token()}` },
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new Error(
        `the internal mail service is unreachable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as {
        message?: string | string[];
      } | null;
      const reason = Array.isArray(body?.message)
        ? body.message.join('; ')
        : (body?.message ?? '');
      throw new Error(
        `the internal mail service answered ${res.status}${reason ? `: ${reason}` : ''}`,
      );
    }
    // Never log the subject or body: they carry codes and personal details, and this line
    // lands in the pm2 log on the server.
    this.logger.log(
      `sent ${kind.toLowerCase()} mail to ${mask(opts.to)} in ${Date.now() - started}ms`,
    );
  }

  /** Our two addresses as the internal API has them (see `systemAddresses`). */
  addresses(): Promise<SystemAddresses> {
    return systemAddresses(this.config);
  }

  private secret(): string {
    return (this.config.get<string>('CUSTOMER_JWT_SECRET') ?? '').trim();
  }

  private base(): string {
    return internalBase(this.config);
  }

  private token(): string {
    return systemToken(this.secret());
  }
}

function internalBase(config: ConfigService): string {
  return (
    config.get<string>('INTERNAL_API_URL') ?? 'http://localhost:3000/api'
  ).replace(/\/+$/, '');
}

function systemToken(secret: string): string {
  return new JwtService({ secret }).sign(
    { typ: CUSTOMER_SYSTEM_TOKEN_TYPE },
    { expiresIn: '2m' },
  );
}

export interface SystemAddresses {
  /** agent@email.cygfinance.com — where customers email the AI; null = not set up. */
  agent: string | null;
  notification: string | null;
}

let addressCache: { at: number; value: SystemAddresses } | null = null;
const ADDRESS_TTL_MS = 10 * 60_000;
const addressLogger = new Logger('SystemAddresses');

/**
 * Our two addresses as the internal API has them (`GET system-mail/addresses`) — the
 * internal `.env` (`CUSTOMER_ALIAS`, `NOTIFICATION_ADDRESS`) is their one source. Cached 10
 * minutes per process; when it cannot be reached the last answer (else nulls) is used and
 * the failure is not cached. A free function so `firmReach` can use it with no injection.
 */
export async function systemAddresses(
  config: ConfigService,
): Promise<SystemAddresses> {
  if (addressCache && Date.now() - addressCache.at < ADDRESS_TTL_MS)
    return addressCache.value;
  try {
    const secret = (config.get<string>('CUSTOMER_JWT_SECRET') ?? '').trim();
    if (!secret) throw new Error('CUSTOMER_JWT_SECRET is not set');
    const res = await fetch(`${internalBase(config)}/system-mail/addresses`, {
      headers: { Authorization: `Bearer ${systemToken(secret)}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    const body = (await res.json()) as Partial<SystemAddresses>;
    const value = {
      agent: body.agent ?? null,
      notification: body.notification ?? null,
    };
    addressCache = { at: Date.now(), value };
    return value;
  } catch (err) {
    addressLogger.warn(
      `system mail addresses not read: ${err instanceof Error ? err.message : String(err)}`,
    );
    return addressCache?.value ?? { agent: null, notification: null };
  }
}

function mask(email: string): string {
  const [user, domain] = email.split('@');
  return domain ? `${(user ?? '').slice(0, 1)}***@${domain}` : '***';
}
