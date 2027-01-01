import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { VoiceDeps } from './voice-session';
import { VoiceSession } from './voice-session';
import { liveCalls } from './live-calls';

/** A socket that records what is sent to it and lets the test push messages in. */
class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sent: Array<Record<string, unknown>> = [];
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
  push(event: unknown) {
    this.emit('message', Buffer.from(JSON.stringify(event)));
  }
  types() {
    return this.sent.map((e) => e.type ?? e.event);
  }
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

function setup(language = 'en', claims: Record<string, unknown> = {}) {
  const phone = new FakeSocket();
  const openai = new FakeSocket();
  const conversation = {
    id: 3,
    customerId: 7,
    companyId: null,
    channel: 'VOICE',
    peer: '+15145550001',
    bookChosen: true,
  };
  const saved: Array<[string, string]> = [];
  const deps = {
    prisma: {
      customer: { findFirst: jest.fn(() => ({ name: 'Dana Smith' })) },
      aiConversation: { findUnique: jest.fn(() => conversation) },
      company: { findMany: jest.fn(() => []) },
    },
    calls: {
      verify: jest.fn((t: string) =>
        t === 'good'
          ? {
              typ: 'voice-call',
              sub: 7,
              peer: '+15145550001',
              to: '+14385550000',
              dir: 'INBOUND',
              ...claims,
            }
          : null,
      ),
      settings: jest.fn(() => ({
        enabled: true,
        voice: 'cedar',
        greeting: null,
        maxMinutes: 15,
        language,
      })),
      conversationFor: jest.fn(() => conversation),
      started: jest.fn(),
      ended: jest.fn(() => Promise.resolve()),
      notePersonOutcome: jest.fn(),
      prospectStarted: jest.fn(),
      prospectEnded: jest.fn(),
    },
    support: {
      start: jest.fn(() =>
        Promise.resolve({
          instructions: 'THE OWNER OF ACME',
          opening: 'Greet the owner.',
          tools: [{ name: 'find_transactions', parameters: {} }],
        }),
      ),
      tool: jest.fn(() => Promise.resolve('{"transactions":[]}')),
      said: jest.fn(() => Promise.resolve()),
      ended: jest.fn(() => Promise.resolve()),
    },
    assistant: {
      isOverLimit: jest.fn(() => false),
      promptFor: jest.fn(() => 'THE SAME PROMPT AS THE CHAT'),
      save: jest.fn((_c: unknown, role: string, text: string) => {
        saved.push([role, text]);
        return { id: saved.length };
      }),
    },
    tools: {
      run: jest.fn(() => ({
        content: '{"url":"https://x"}',
        action: { tool: 'get_link', ok: true, summary: 'Link' },
      })),
    },
    signalwire: {
      startRecording: jest.fn(() => 'RE1'),
      hangup: jest.fn(),
    },
    openaiKey: 'sk-test',
    model: null,
    connect: jest.fn(() => openai),
  };
  new VoiceSession(phone as unknown as WebSocket, deps as unknown as VoiceDeps);
  return { phone, openai, deps, saved };
}

describe('VoiceSession (step12)', () => {
  it('refuses a stream without a valid token', async () => {
    const { phone, deps } = setup();
    phone.push({
      event: 'start',
      start: {
        streamSid: 'MZ',
        callSid: 'CA',
        customParameters: { token: 'bad' },
      },
    });
    await flush();
    expect(phone.readyState).toBe(WebSocket.CLOSED);
    expect(deps.connect).not.toHaveBeenCalled();
  });

  it('bridges the call to Realtime as the same agent: prompt, voice, tools, greeting', async () => {
    const { phone, openai, deps } = setup();
    phone.push({
      event: 'start',
      start: {
        streamSid: 'MZ',
        callSid: 'CA',
        customParameters: { token: 'good' },
      },
    });
    await flush();
    expect(deps.signalwire.startRecording).toHaveBeenCalledWith('CA');
    openai.emit('open');
    await flush();
    const update = openai.sent[0] as {
      session: {
        instructions: string;
        audio: { output: { voice: string } };
        tools: unknown[];
      };
    };
    expect(update.session.instructions).toBe('THE SAME PROMPT AS THE CHAT');
    expect(update.session.audio.output.voice).toBe('cedar');
    expect(update.session.tools.length).toBeGreaterThan(5);
    expect(openai.types()).toContain('response.create');

    // Caller audio goes to OpenAI; the AI's audio goes back to the phone.
    phone.push({
      event: 'media',
      media: { payload: 'AAAA', track: 'inbound' },
    });
    openai.push({ type: 'response.output_audio.delta', delta: 'BBBB' });
    await flush();
    expect(openai.sent).toContainEqual({
      type: 'input_audio_buffer.append',
      audio: 'AAAA',
    });
    expect(phone.sent).toContainEqual({
      event: 'media',
      streamSid: 'MZ',
      media: { payload: 'BBBB' },
    });
  });

  it("starts in the admin's language and lets the caller switch", async () => {
    const { phone, openai, deps } = setup('fr');
    phone.push({
      event: 'start',
      start: {
        streamSid: 'MZ',
        callSid: 'CA',
        customParameters: { token: 'good' },
      },
    });
    await flush();
    openai.emit('open');
    await flush();
    const [, extra] = deps.assistant.promptFor.mock.calls[0] as unknown as [
      unknown,
      { note: string },
    ];
    expect(extra.note).toContain('Speak French by default');
    expect(extra.note).toContain('If the caller asks you to speak another language');
    expect(extra.note).toContain('Never switch because of a single word');
    const opening = openai.sent.find((e) => e.type === 'response.create') as {
      response: { instructions: string };
    };
    expect(opening.response.instructions).toMatch(/^In French:/);
  });

  it('runs tools like the chat, saves both sides, and lets the caller interrupt', async () => {
    const { phone, openai, deps, saved } = setup();
    phone.push({
      event: 'start',
      start: {
        streamSid: 'MZ',
        callSid: 'CA',
        customParameters: { token: 'good' },
      },
    });
    await flush();
    openai.emit('open');
    openai.push({
      type: 'conversation.item.input_audio_transcription.completed',
      transcript: 'Send me my report',
    });
    openai.push({ type: 'response.created' });
    openai.push({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'get_link',
      arguments: '{"type":"report"}',
    });
    await flush();
    expect(deps.tools.run).toHaveBeenCalledWith(
      'get_link',
      '{"type":"report"}',
      expect.objectContaining({
        scope: { customerId: 7, companyId: null },
        messageId: 1,
      }),
    );
    expect(openai.sent).toContainEqual({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: 'c1',
        output: '{"url":"https://x"}',
      },
    });
    openai.push({ type: 'response.done' });
    openai.push({
      type: 'response.output_audio_transcript.done',
      transcript: 'I texted you the link.',
    });
    await flush();
    expect(saved).toEqual([
      ['USER', 'Send me my report'],
      ['ASSISTANT', 'I texted you the link.'],
    ]);

    openai.push({ type: 'response.created' });
    openai.push({ type: 'input_audio_buffer.speech_started' });
    await flush();
    expect(phone.sent).toContainEqual({ event: 'clear', streamSid: 'MZ' });
    // OpenAI cancels the answer itself (interrupt_response) — never a second cancel.
    expect(openai.types()).not.toContain('response.cancel');

    phone.push({ event: 'stop' });
    await flush();
    expect(deps.calls.ended).toHaveBeenCalledWith(
      'CA',
      expect.objectContaining({ recordingSid: 'RE1', wav: null }),
    );
  });
  describe('while a tool runs', () => {
    async function started(
      spokeFirst: boolean,
    ): Promise<{ openai: FakeSocket; finish: () => void }> {
      const { phone, openai, deps } = setup();
      let finish = () => {};
      deps.tools.run.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({ content: '{"total":412}', action: undefined });
          }) as never,
      );
      phone.push({
        event: 'start',
        start: {
          streamSid: 'MZ',
          callSid: 'CA',
          customParameters: { token: 'good' },
        },
      });
      await flush();
      openai.emit('open');
      await flush();
      openai.sent = [];
      openai.push({ type: 'response.created' });
      if (spokeFirst)
        openai.push({ type: 'response.output_audio.delta', delta: 'BBBB' });
      openai.push({
        type: 'response.function_call_arguments.done',
        call_id: 'c1',
        name: 'search_transactions',
        arguments: '{}',
      });
      openai.push({ type: 'response.done' });
      await flush();
      return { openai, finish: () => finish() };
    }

    it('says "let me check" when the model went to a tool without a word', async () => {
      const { openai, finish } = await started(false);
      const filler = openai.sent.find((e) => e.type === 'response.create') as {
        response: { instructions: string; tool_choice: string };
      };
      expect(filler.response.instructions).toMatch(/let me check/i);
      expect(filler.response.tool_choice).toBe('none');

      // The answer waits for the filler to finish AND the tool to return.
      openai.push({ type: 'response.created' });
      finish();
      await flush();
      expect(
        openai.types().filter((t) => t === 'response.create'),
      ).toHaveLength(1);
      openai.push({ type: 'response.done' });
      await flush();
      expect(openai.sent.slice(-2)).toEqual([
        {
          type: 'conversation.item.create',
          item: {
            type: 'function_call_output',
            call_id: 'c1',
            output: '{"total":412}',
          },
        },
        { type: 'response.create' },
      ]);
    });

    it('adds nothing when the model already said something', async () => {
      const { openai, finish } = await started(true);
      expect(openai.types()).not.toContain('response.create');
      finish();
      await flush();
      expect(openai.sent.at(-1)).toEqual({ type: 'response.create' });
    });
  });

  // step12h: a note from outside the call (the strong AI's result, a prospect's text).
  it('hands a live note to the agent only once it is quiet, and forgets the call when it ends', async () => {
    const { phone, openai } = setup();
    phone.push({
      event: 'start',
      start: {
        streamSid: 'MZ',
        callSid: 'CA',
        customParameters: { token: 'good' },
      },
    });
    await flush();
    openai.emit('open');
    await flush();
    openai.push({ type: 'response.created' });
    await flush();
    openai.sent = [];

    expect(liveCalls.toConversation(3, '[Specialist result: redo it]')).toBe(
      true,
    );
    expect(openai.sent).toEqual([]); // the greeting is still being spoken

    openai.push({ type: 'response.done' });
    await flush();
    expect(openai.sent).toEqual([
      {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [
            { type: 'input_text', text: '[Specialist result: redo it]' },
          ],
        },
      },
      { type: 'response.create' },
    ]);

    phone.close();
    await flush();
    expect(liveCalls.toConversation(3, 'too late')).toBe(false);
  });
});

describe('VoiceSession — a call to someone else (end_call)', () => {
  async function thirdParty() {
    const t = setup('en', {
      dir: 'OUTBOUND',
      purpose: 'THIRD_PARTY',
      script: 'You can register new companies on cygfinance.com',
      contactName: 'Chaim',
    });
    t.phone.push({
      event: 'start',
      start: { streamSid: 'MZ', callSid: 'CA', customParameters: { token: 'good' } },
    });
    await flush();
    t.openai.emit('open');
    await flush();
    return t;
  }

  it('has only the end_call tool, and hangs up once the goodbye has played', async () => {
    const { phone, openai, deps } = await thirdParty();
    const update = openai.sent[0] as {
      session: { tools: Array<{ name: string }>; tool_choice: string };
    };
    expect(update.session.tools.map((t) => t.name)).toEqual(['end_call']);
    expect(update.session.tool_choice).toBe('auto');

    // 2026-10-28: the AI talked to a voicemail menu for four minutes — it could not hang up.
    openai.push({ type: 'response.created' });
    openai.push({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'end_call',
      arguments: '{"outcome":"VOICEMAIL","reply":""}',
    });
    await flush();
    expect(deps.calls.notePersonOutcome).toHaveBeenCalledWith('CA', {
      outcome: 'VOICEMAIL',
      reply: '',
    });
    // Still speaking: no mark yet, and the call is up.
    expect(phone.sent.some((e) => e.event === 'mark')).toBe(false);
    openai.push({ type: 'response.done' });
    await flush();
    expect(phone.sent).toContainEqual({
      event: 'mark',
      streamSid: 'MZ',
      mark: { name: 'end_call' },
    });
    // The voicemail menu talks on: no new answer is let through.
    openai.push({ type: 'response.created' });
    await flush();
    expect(openai.types().filter((t) => t === 'response.cancel')).toHaveLength(1);
    expect(phone.readyState).toBe(WebSocket.OPEN);
    // SignalWire echoes the mark once the goodbye has played → hang up.
    phone.push({ event: 'mark', streamSid: 'MZ', mark: { name: 'end_call' } });
    await flush();
    expect(phone.readyState).toBe(WebSocket.CLOSED);
  });
});

describe('VoiceSession — the AI support line (step11 2027)', () => {
  it('gives the internal API the words and the tools, and touches no customer', async () => {
    const { phone, openai, deps, saved } = setup('en', {
      sub: 0,
      purpose: 'COMPANY_SUPPORT',
    });
    phone.push({
      event: 'start',
      start: {
        streamSid: 'MZ',
        callSid: 'CA9',
        customParameters: { token: 'good' },
      },
    });
    await flush();
    expect(deps.support.start).toHaveBeenCalledWith('CA9');
    openai.emit('open');
    await flush();
    const session = JSON.stringify(
      openai.sent.find((e) => e.type === 'session.update'),
    );
    expect(session).toContain('THE OWNER OF ACME');
    expect(session).toContain('find_transactions');

    openai.push({
      type: 'conversation.item.input_audio_transcription.completed',
      transcript: 'How much was the rent?',
    });
    openai.push({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'find_transactions',
      arguments: '{"search":"rent"}',
    });
    await flush();
    expect(deps.support.said).toHaveBeenCalledWith(
      'CA9',
      'OWNER',
      'How much was the rent?',
    );
    expect(deps.support.tool).toHaveBeenCalledWith(
      'CA9',
      'find_transactions',
      '{"search":"rent"}',
    );
    phone.push({ event: 'stop' });
    await flush();
    expect(deps.support.ended).toHaveBeenCalledTimes(1);

    expect(deps.prisma.customer.findFirst).not.toHaveBeenCalled();
    expect(deps.calls.conversationFor).not.toHaveBeenCalled();
    expect(deps.tools.run).not.toHaveBeenCalled();
    expect(deps.signalwire.startRecording).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });
});
