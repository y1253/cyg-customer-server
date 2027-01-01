import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { ToolDefinition } from '../ai/openai.client';
import { CUSTOMER_SYSTEM_TOKEN_TYPE } from '../mail/mail.service';

export interface SupportCallStart {
  instructions: string;
  /** What the AI is told to say first. */
  opening: string;
  tools: ToolDefinition[];
}

/**
 * step11 (2027-01-01): a call to the INTERNAL app's AI support line — a company's owner, who is no
 * customer here. This server only carries the sound; what the AI is told, its tools and the
 * transcript are the internal API's (`ai-support-system/calls/:callSid`), which decided whose
 * company the call is about when it came in.
 */
export class SupportCallsClient {
  constructor(private readonly config: ConfigService) {}

  start(callSid: string): Promise<SupportCallStart> {
    return this.post(callSid, 'start', {}) as Promise<SupportCallStart>;
  }

  async tool(callSid: string, name: string, args: string): Promise<string> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(args || '{}');
    } catch {
      return 'The arguments were not valid JSON.';
    }
    const { result } = (await this.post(callSid, 'tool', {
      name,
      args: parsed,
    })) as { result: unknown };
    return JSON.stringify(result ?? null);
  }

  async said(
    callSid: string,
    who: 'OWNER' | 'AI',
    text: string,
  ): Promise<void> {
    await this.post(callSid, 'said', { who, text: text.slice(0, 5000) });
  }

  async ended(callSid: string, durationSec: number): Promise<void> {
    await this.post(callSid, 'ended', { durationSec });
  }

  private async post(
    callSid: string,
    step: string,
    body: unknown,
  ): Promise<unknown> {
    const secret = (
      this.config.get<string>('CUSTOMER_JWT_SECRET') ?? ''
    ).trim();
    if (!secret) throw new Error('CUSTOMER_JWT_SECRET is not set');
    const base = (
      this.config.get<string>('INTERNAL_API_URL') ?? 'http://localhost:3000/api'
    ).replace(/\/+$/, '');
    const token = new JwtService({ secret }).sign(
      { typ: CUSTOMER_SYSTEM_TOKEN_TYPE },
      { expiresIn: '2m' },
    );
    const res = await fetch(
      `${base}/ai-support-system/calls/${encodeURIComponent(callSid)}/${step}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!res.ok)
      throw new Error(`the internal API answered ${res.status} to "${step}"`);
    return res.status === 204 ? null : res.json();
  }
}
