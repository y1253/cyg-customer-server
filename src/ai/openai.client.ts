import { currentAiUsage } from './ai-usage.context';
import {
  BadGatewayException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiUsageService } from '../ai-usage/ai-usage.service';

const CHAT_URL = 'https://api.openai.com/v1/chat/completions';
const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const TRANSCRIBE_URL = 'https://api.openai.com/v1/audio/transcriptions';

export type ChatContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'file'; file: { filename: string; file_data: string } }
      | {
          type: 'image_url';
          image_url: { url: string; detail?: 'low' | 'high' | 'auto' };
        }
    >;

export interface ChatRequest {
  model: string;
  system: string;
  user: ChatContent;
  /** A JSON schema the reply must satisfy (OpenAI structured outputs, strict). */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  temperature?: number;
  maxTokens?: number;
  timeoutMs: number;
}

/** One tool call the model asked for; `arguments` is its JSON text, unparsed. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** A message of a multi-turn, tool-using conversation (`chatMessages`). */
export type AgentMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

/** A function the model may call (OpenAI "tools", type function). */
export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON schema of the arguments object. */
  parameters: Record<string, unknown>;
}

export interface AgentRequest {
  model: string;
  messages: AgentMessage[];
  tools?: ToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  /**
   * step12: a reasoning model's effort (the strong AI, gpt-6-astra) — `responsesAgent` only.
   * Measured 2026-10-21: chat completions REFUSES function tools together with
   * `reasoning_effort` for gpt-6-astra ("use /v1/responses"), so a reasoning model with tools
   * goes through the Responses API.
   */
  reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  timeoutMs: number;
}

/** What one round answered: text, tool calls, or both. */
export interface AgentReply {
  content: string | null;
  toolCalls: ToolCall[];
}

/** The chat-completions body for an agent round — pure, so its shape is tested. */
export function agentBody(req: AgentRequest): Record<string, unknown> {
  return {
    model: req.model,
    temperature: req.temperature ?? 0.2,
    max_tokens: req.maxTokens,
    messages: req.messages.map((m) => {
      if (m.role === 'tool') {
        return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
      }
      if (m.role === 'assistant') {
        return {
          role: 'assistant',
          content: m.content,
          ...(m.toolCalls?.length && {
            tool_calls: m.toolCalls.map((c) => ({
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: c.arguments },
            })),
          }),
        };
      }
      return { role: m.role, content: m.content };
    }),
    ...(req.tools?.length && {
      tools: req.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      })),
      tool_choice: 'auto',
    }),
  };
}

/**
 * The Responses-API body for an agent round (step12, the strong AI) — pure, so its shape is
 * tested. Stateless (`store: false`): the whole history goes in every round, the system message
 * as `instructions`, a tool call as a `function_call` item and its result as
 * `function_call_output`. Verified live 2026-10-21 against gpt-6-astra: a two-round tool loop
 * works without passing the model's reasoning items back.
 */
export function responsesBody(req: AgentRequest): Record<string, unknown> {
  const instructions = req.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const input = req.messages.flatMap((m): Record<string, unknown>[] => {
    switch (m.role) {
      case 'system':
        return [];
      case 'user':
        return [{ role: 'user', content: m.content }];
      case 'tool':
        return [
          {
            type: 'function_call_output',
            call_id: m.toolCallId,
            output: m.content,
          },
        ];
      case 'assistant':
        return [
          ...(m.content ? [{ role: 'assistant', content: m.content }] : []),
          ...(m.toolCalls ?? []).map((c) => ({
            type: 'function_call',
            call_id: c.id,
            name: c.name,
            arguments: c.arguments,
          })),
        ];
    }
  });
  return {
    model: req.model,
    store: false,
    ...(instructions && { instructions }),
    input,
    ...(req.reasoningEffort
      ? { reasoning: { effort: req.reasoningEffort } }
      : { temperature: req.temperature ?? 0.2 }),
    ...(req.maxTokens && { max_output_tokens: req.maxTokens }),
    ...(req.tools?.length && {
      tools: req.tools.map((t) => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
      tool_choice: 'auto',
    }),
  };
}

/** The Responses API's output items → text and tool calls (reasoning items are skipped). */
export function parseResponsesOutput(output: unknown): AgentReply {
  const items = Array.isArray(output)
    ? (output as Record<string, unknown>[])
    : [];
  const toolCalls: ToolCall[] = [];
  const texts: string[] = [];
  for (const item of items) {
    if (
      item.type === 'function_call' &&
      typeof item.call_id === 'string' &&
      typeof item.name === 'string'
    ) {
      toolCalls.push({
        id: item.call_id,
        name: item.name,
        arguments: typeof item.arguments === 'string' ? item.arguments : '{}',
      });
    } else if (item.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content as Record<string, unknown>[]) {
        const text = part.type === 'refusal' ? part.refusal : part.text;
        if (typeof text === 'string' && text.trim()) texts.push(text.trim());
      }
    }
  }
  return { content: texts.length ? texts.join('\n') : null, toolCalls };
}

/**
 * The one way this server talks to OpenAI: plain `fetch`, like the internal app's
 * `AiService.chat` (no SDK). Never logs a key, a prompt or a document — only the model,
 * the status and the timing.
 */
@Injectable()
export class OpenAiClient {
  private readonly logger = new Logger(OpenAiClient.name);

  constructor(
    private readonly config: ConfigService,
    /** step12: cost tracking; absent in scripts and specs. */
    @Optional() private readonly usage?: AiUsageService,
  ) {}

  get configured(): boolean {
    return Boolean(this.config.get<string>('OPENAI_API_KEY')?.trim());
  }

  /** The reply text (for a schema request: the JSON string). */
  async chat(req: ChatRequest): Promise<string> {
    const key = this.config.get<string>('OPENAI_API_KEY')?.trim();
    if (!key) throw new BadGatewayException('The AI service is not configured');

    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(CHAT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: req.model,
          temperature: req.temperature ?? 0,
          max_tokens: req.maxTokens,
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
          ...(req.jsonSchema && {
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: req.jsonSchema.name,
                strict: true,
                schema: req.jsonSchema.schema,
              },
            },
          }),
        }),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.name : 'error';
      this.logger.warn(
        `openai ${req.model} FAILED ${reason} ${Date.now() - started}ms`,
      );
      throw new BadGatewayException('The AI service could not be reached');
    }

    const data = (await res.json().catch(() => null)) as {
      error?: { message?: string };
      usage?: unknown;
      choices?: Array<{
        message?: { content?: string | null; refusal?: string | null };
        finish_reason?: string;
      }>;
    } | null;
    this.logger.log(
      `openai ${req.model} ${res.status} ${Date.now() - started}ms`,
    );
    this.usage?.record(req.model, 'chat', data?.usage, Date.now() - started);

    if (!res.ok) {
      throw new BadGatewayException(
        data?.error?.message ?? `The AI service answered ${res.status}`,
      );
    }
    const choice = data?.choices?.[0];
    if (choice?.message?.refusal) {
      throw new BadGatewayException('The AI declined to read this document');
    }
    if (choice?.finish_reason === 'length') {
      throw new BadGatewayException(
        'The AI reply was cut off (document section too long)',
      );
    }
    const content = choice?.message?.content?.trim();
    if (!content)
      throw new BadGatewayException('The AI returned an empty reply');
    return content;
  }

  /**
   * One round of a tool-using conversation (the AI assistant, step11): the whole history
   * in, the model's text and/or tool calls out. The caller runs the tools and calls again.
   */
  async chatMessages(req: AgentRequest): Promise<AgentReply> {
    const key = this.config.get<string>('OPENAI_API_KEY')?.trim();
    if (!key) throw new BadGatewayException('The AI service is not configured');
    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(CHAT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(agentBody(req)),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.name : 'error';
      this.logger.warn(
        `openai ${req.model} agent FAILED ${reason} ${Date.now() - started}ms`,
      );
      throw new BadGatewayException('The AI service could not be reached');
    }
    const data = (await res.json().catch(() => null)) as {
      error?: { message?: string };
      usage?: unknown;
      choices?: Array<{
        message?: {
          content?: string | null;
          refusal?: string | null;
          tool_calls?: Array<{
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    } | null;
    this.logger.log(
      `openai ${req.model} agent ${res.status} ${Date.now() - started}ms`,
    );
    this.usage?.record(req.model, 'chat', data?.usage, Date.now() - started);
    if (!res.ok) {
      throw new BadGatewayException(
        data?.error?.message ?? `The AI service answered ${res.status}`,
      );
    }
    const message = data?.choices?.[0]?.message;
    const toolCalls = (message?.tool_calls ?? []).flatMap((c) =>
      c.id && c.function?.name
        ? [
            {
              id: c.id,
              name: c.function.name,
              arguments: c.function.arguments ?? '{}',
            },
          ]
        : [],
    );
    const content =
      message?.content?.trim() || message?.refusal?.trim() || null;
    return { content, toolCalls };
  }

  /**
   * `chatMessages` through the Responses API (step12): the strong AI's reasoning model, which
   * chat completions refuses when tools come with a reasoning effort.
   */
  async responsesAgent(req: AgentRequest): Promise<AgentReply> {
    const key = this.config.get<string>('OPENAI_API_KEY')?.trim();
    if (!key) throw new BadGatewayException('The AI service is not configured');
    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(RESPONSES_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(responsesBody(req)),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.name : 'error';
      this.logger.warn(
        `openai ${req.model} responses FAILED ${reason} ${Date.now() - started}ms`,
      );
      throw new BadGatewayException('The AI service could not be reached');
    }
    const data = (await res.json().catch(() => null)) as {
      error?: { message?: string };
      output?: unknown;
      usage?: unknown;
    } | null;
    this.logger.log(
      `openai ${req.model} responses ${res.status} ${Date.now() - started}ms`,
    );
    this.usage?.record(
      req.model,
      'responses',
      data?.usage,
      Date.now() - started,
    );
    if (!res.ok) {
      throw new BadGatewayException(
        data?.error?.message ?? `The AI service answered ${res.status}`,
      );
    }
    return parseResponsesOutput(data?.output);
  }

  /**
   * Speech to text (`/v1/audio/transcriptions`), the internal app's `transcribeAudio`
   * shape: multipart `file` + `model` + `response_format`. No steering prompt — the
   * internal app measured that a prompt makes near-silence come back as the prompt.
   * An empty string is silence, not an error.
   */
  async transcribe(
    audio: Buffer,
    filename: string,
    mimeType: string,
    timeoutMs = 120_000,
  ): Promise<string> {
    const key = this.config.get<string>('OPENAI_API_KEY')?.trim();
    if (!key) throw new BadGatewayException('The AI service is not configured');
    const model =
      this.config.get<string>('OPENAI_TRANSCRIBE_MODEL')?.trim() ||
      'gpt-4o-mini-transcribe';
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(audio)], { type: mimeType }),
      filename,
    );
    form.append('model', model);
    form.append('response_format', 'json');

    const started = Date.now();
    let res: Response;
    try {
      // No Content-Type: fetch sets the multipart boundary itself.
      res = await fetch(TRANSCRIBE_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.name : 'error';
      this.logger.warn(
        `openai ${model} transcribe FAILED ${reason} ${Date.now() - started}ms`,
      );
      throw new BadGatewayException('The AI service could not be reached');
    }
    const data = (await res.json().catch(() => null)) as {
      text?: string;
      usage?: unknown;
      error?: { message?: string };
    } | null;
    this.logger.log(
      `openai ${model} transcribe ${res.status} ${Date.now() - started}ms`,
    );
    this.usage?.record(
      model,
      'transcribe',
      data?.usage,
      Date.now() - started,
      // A bug report's recording is our cost, not the customer's (limit by cost).
      currentAiUsage().feature === 'REQUESTS' ? 'REQUESTS' : 'TRANSCRIBE',
    );
    if (!res.ok) {
      throw new BadGatewayException(
        data?.error?.message ?? `The AI service answered ${res.status}`,
      );
    }
    return (data?.text ?? '').trim();
  }

  /**
   * step8 (2026-12-10): speech to text WITH times — `whisper-1`, `verbose_json`, one segment
   * per phrase (`start` / `end` in seconds), so a screen recording holding several requests
   * can be cut into one piece per request. The gpt-4o transcribe models give no times.
   */
  async transcribeTimed(
    audio: Buffer,
    filename: string,
    mimeType: string,
    timeoutMs = 180_000,
  ): Promise<{
    text: string;
    segments: Array<{ start: number; end: number; text: string }>;
  }> {
    const key = this.config.get<string>('OPENAI_API_KEY')?.trim();
    if (!key) throw new BadGatewayException('The AI service is not configured');
    const model = 'whisper-1';
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(audio)], { type: mimeType }),
      filename,
    );
    form.append('model', model);
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'segment');

    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(TRANSCRIBE_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.name : 'error';
      this.logger.warn(
        `openai ${model} transcribe FAILED ${reason} ${Date.now() - started}ms`,
      );
      throw new BadGatewayException('The AI service could not be reached');
    }
    const data = (await res.json().catch(() => null)) as {
      text?: string;
      usage?: unknown;
      segments?: Array<{ start?: number; end?: number; text?: string }>;
      error?: { message?: string };
    } | null;
    this.logger.log(
      `openai ${model} transcribe ${res.status} ${Date.now() - started}ms`,
    );
    this.usage?.record(
      model,
      'transcribe',
      data?.usage,
      Date.now() - started,
      // A bug report's recording is our cost, not the customer's (limit by cost).
      currentAiUsage().feature === 'REQUESTS' ? 'REQUESTS' : 'TRANSCRIBE',
    );
    if (!res.ok) {
      throw new BadGatewayException(
        data?.error?.message ?? `The AI service answered ${res.status}`,
      );
    }
    const segments = (data?.segments ?? [])
      .map((s) => ({
        start: Number(s.start) || 0,
        end: Number(s.end) || Number(s.start) || 0,
        text: (s.text ?? '').trim(),
      }))
      .filter((s) => s.text);
    return { text: (data?.text ?? '').trim(), segments };
  }
}
