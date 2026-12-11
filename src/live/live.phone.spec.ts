import { HttpException } from '@nestjs/common';
import { EventEmitter } from 'events';
import { JwtService } from '@nestjs/jwt';
import { Subject } from 'rxjs';
import { LivePhoneLine } from './live-phone';
import { LiveRecording } from './live-recording';
import { LiveRun } from './live-run';
import { LiveService, type LiveSocket } from './live.service';

jest.mock('../bookkeeping/books', () => ({
  ensureDefaultBook: jest.fn(() =>
    Promise.resolve({ customerId: 7, bookId: 3, companyId: null }),
  ),
  ownBook: jest.fn(() =>
    Promise.resolve({ customerId: 7, bookId: 3, companyId: null }),
  ),
}));

const SECRET = 'spec-secret';

/** 2026-12-11: the voice of a live session / screen recording on a phone call we place. */
describe('LiveService by phone', () => {
  const services: LiveService[] = [];

  function setup(opts: { phone?: string | null; canCall?: boolean } = {}) {
    // Finishing never waits the 15 s grace for the browser's last chunk.
    jest.spyOn(LiveRecording.prototype, 'waitForEnd').mockResolvedValue();
    const prisma = {
      featureRequestCustomer: { count: jest.fn().mockResolvedValue(0) },
      requestVideo: { update: jest.fn().mockResolvedValue({}) },
      customer: {
        findFirst: jest.fn().mockResolvedValue({
          phoneE164: opts.phone === undefined ? '+15145550100' : opts.phone,
        }),
        findUnique: jest.fn().mockResolvedValue({ name: 'Dana Levi' }),
      },
      book: { findUnique: jest.fn().mockResolvedValue({ name: 'Company1' }) },
      liveSession: {
        create: jest.fn().mockResolvedValue({ id: 9 }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({}),
      },
    };
    const status$ = new Subject<{
      callSid: string;
      status: string;
      durationSec: number | null;
    }>();
    const voice = {
      otherCallStatus$: status$,
      canCall: jest.fn().mockResolvedValue(opts.canCall ?? true),
      planRefusal: jest.fn().mockResolvedValue(null),
      fromNumber: jest.fn().mockResolvedValue('+14385550199'),
      liveStreamUrl: () => 'wss://cyg.test/api/live/phone',
      statusUrl: () => 'https://cyg.test/api/voice/status',
      settings: jest.fn().mockResolvedValue({ language: 'en', voice: 'marin' }),
    };
    const signalwire = {
      createCall: jest
        .fn<Promise<string>, [{ to: string; from: string; laml: string }]>()
        .mockResolvedValue('CA1'),
      hangup: jest.fn().mockResolvedValue(undefined),
    };
    const commUsage = { callStarted: jest.fn(), callEnded: jest.fn() };
    const config = {
      get: (k: string) => (k === 'OPENAI_API_KEY' ? 'sk-test' : undefined),
      getOrThrow: () => SECRET,
    };
    const service = new LiveService(
      prisma as never,
      config as never,
      { enabled: true, isOverLimit: () => Promise.resolve(false) } as never,
      {} as never,
      {} as never,
      {} as never,
      voice as never,
      { file: jest.fn() } as never,
      signalwire as never,
      new JwtService({}),
      commUsage as never,
    );
    services.push(service);
    // Subscribes to the calls' status reports (synchronously, before its first await).
    void service.onModuleInit();
    const sent: Record<string, unknown>[] = [];
    const socket: LiveSocket = {
      ws: {
        readyState: 1,
        send: (t: string) =>
          sent.push(JSON.parse(t) as Record<string, unknown>),
      } as never,
      customerId: 7,
      recordingFor: null,
    };
    service.addSocket(socket);
    return { service, prisma, voice, signalwire, commUsage, sent, status$ };
  }

  /** The token the call's LaML carried. */
  const tokenOf = (laml: string) =>
    /name="token" value="([^"]+)"/.exec(laml)?.[1] ?? null;

  /** A fake SignalWire stream that has said `start`. */
  function answer(service: LiveService, token: string | null) {
    const ws = Object.assign(new EventEmitter(), {
      readyState: 1,
      send: jest.fn(),
      close: jest.fn(),
    });
    const line = new LivePhoneLine(ws as never);
    line.startedAt = Date.now();
    line.callSid = 'CA1';
    service.phoneStarted(line, token);
    return { line, ws };
  }

  afterEach(async () => {
    for (const s of services.splice(0)) s.onModuleDestroy();
    jest.restoreAllMocks();
    // Lets background finishes settle.
    await new Promise((r) => setTimeout(r, 20));
  });

  it('asks for a phone number first, and refuses when calls are off', async () => {
    const none = setup({ phone: null });
    await expect(
      none.service.startRecording(7, { type: 'BUG', voice: 'PHONE' }),
    ).rejects.toThrow(/Add your phone number/);
    expect(none.prisma.liveSession.create).not.toHaveBeenCalled();

    const off = setup({ canCall: false });
    await expect(
      off.service.startRecording(7, { type: 'BUG', voice: 'PHONE' }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(off.signalwire.createCall).not.toHaveBeenCalled();
  });

  it('a recording calls them, says it started, keeps the call and ends when they hang up', async () => {
    const { service, prisma, signalwire, commUsage, sent } = setup();
    await service.startRecording(7, {
      type: 'BUG',
      voice: 'PHONE',
      lang: 'fr',
    });
    expect(prisma.liveSession.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        mode: 'RECORD',
        voiceChannel: 'PHONE',
        phoneNumber: '+15145550100',
      }),
    });
    const call = signalwire.createCall.mock.calls[0][0] as {
      to: string;
      from: string;
      laml: string;
      record: boolean;
    };
    expect(call).toMatchObject({
      to: '+15145550100',
      from: '+14385550199',
      record: false,
    });
    expect(call.laml).toContain('<Say language="fr-CA">');
    expect(prisma.liveSession.update).toHaveBeenCalledWith({
      where: { id: 9 },
      data: { callSid: 'CA1' },
    });
    expect(commUsage.callStarted).toHaveBeenCalledWith(
      expect.objectContaining({
        callSid: 'CA1',
        purpose: 'LIVE_RECORD',
        direction: 'OUT',
      }),
    );

    // A stream with someone else's / no token is hung up.
    const stranger = answer(service, null);
    expect(stranger.ws.close).toHaveBeenCalled();

    const { ws } = answer(service, tokenOf(call.laml));
    expect(ws.close).not.toHaveBeenCalled();
    expect(sent).toContainEqual({
      type: 'phone',
      sessionId: 9,
      state: 'answered',
    });

    // They hang up: the recording ends like Stop, and the call is hung up on our side too.
    ws.emit('message', Buffer.from(JSON.stringify({ event: 'stop' })), false);
    expect(sent).toContainEqual(
      expect.objectContaining({
        type: 'ended',
        sessionId: 9,
        reason: 'they hung up',
      }),
    );
    expect(signalwire.hangup).toHaveBeenCalledWith('CA1');
  });

  it('a recording goes on without a voice when the phone is not answered', async () => {
    const { service, sent, status$, commUsage } = setup();
    await service.startRecording(7, { type: 'FEATURE', voice: 'PHONE' });
    status$.next({ callSid: 'CA1', status: 'NO_ANSWER', durationSec: 0 });
    expect(sent).toContainEqual({
      type: 'phone',
      sessionId: 9,
      state: 'no-answer',
    });
    expect(sent.some((m) => m.type === 'ended')).toBe(false);
    expect(commUsage.callEnded).toHaveBeenCalledWith('CA1', {
      durationSec: 0,
      recorded: false,
    });
  });

  it('live assistance by phone opens its own μ-law session, greets on answer, ends on no answer', async () => {
    const connect = jest
      .spyOn(LiveRun.prototype, 'connect')
      .mockImplementation(() => undefined);
    const attach = jest
      .spyOn(LiveRun.prototype, 'attachPhone')
      .mockImplementation(() => undefined);
    const { service, prisma, signalwire, sent, status$ } = setup();
    const res = await service.start(7, { voice: 'PHONE' });
    expect(res).toEqual({ sessionId: 9, sdp: null });
    expect(prisma.liveSession.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        voiceChannel: 'PHONE',
        voiceProvider: 'SIGNALWIRE+OPENAI',
      }),
    });
    const session = connect.mock.calls[0][2] as {
      audio: { input: { format: unknown } };
    };
    expect(session.audio.input.format).toEqual({ type: 'audio/pcmu' });

    const laml = (signalwire.createCall.mock.calls[0][0] as { laml: string })
      .laml;
    expect(laml).toContain('<Stream url="wss://cyg.test/api/live/phone">');
    expect(laml).not.toContain('<Say');

    // Not answered: there is no voice, so the session ends.
    status$.next({ callSid: 'CA1', status: 'NO_ANSWER', durationSec: null });
    expect(sent).toContainEqual({
      type: 'phone',
      sessionId: 9,
      state: 'no-answer',
    });
    expect(sent).toContainEqual(
      expect.objectContaining({
        type: 'ended',
        sessionId: 9,
        reason: 'no-answer',
      }),
    );
    expect(signalwire.hangup).toHaveBeenCalledWith('CA1');
    // A late answer of the ended session is refused.
    const late = answer(service, tokenOf(laml));
    expect(late.ws.close).toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  it('live assistance by phone: the answer is handed to the run', async () => {
    jest
      .spyOn(LiveRun.prototype, 'connect')
      .mockImplementation(() => undefined);
    const attach = jest
      .spyOn(LiveRun.prototype, 'attachPhone')
      .mockImplementation(() => undefined);
    const { service, signalwire, sent } = setup();
    await service.start(7, { voice: 'PHONE' });
    const laml = (signalwire.createCall.mock.calls[0][0] as { laml: string })
      .laml;
    answer(service, tokenOf(laml));
    expect(attach).toHaveBeenCalledTimes(1);
    expect(sent).toContainEqual({
      type: 'phone',
      sessionId: 9,
      state: 'answered',
    });
  });
});
