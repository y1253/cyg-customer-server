import { HttpException } from '@nestjs/common';
import { requestsPerDay } from '../feature-requests/feature-requests.store';
import { LiveRecording } from './live-recording';
import { LiveService, type LiveSocket } from './live.service';

jest.mock('../bookkeeping/books', () => ({
  ensureDefaultBook: jest.fn(() =>
    Promise.resolve({ customerId: 7, bookId: 3, companyId: null }),
  ),
  ownBook: jest.fn(() =>
    Promise.resolve({ customerId: 7, bookId: 3, companyId: null }),
  ),
}));

/** 2026-12-09: screen recordings from the bug button — no AI, the socket carries the video. */
describe('LiveService screen recordings', () => {
  function setup(requestsToday = 0) {
    const filer = {
      file: jest.fn().mockResolvedValue({
        id: 55,
        summary: 'Save spins',
        joined: false,
        videoId: 31,
      }),
    };
    const prisma = {
      featureRequestCustomer: {
        count: jest.fn().mockResolvedValue(requestsToday),
      },
      requestVideo: { update: jest.fn().mockResolvedValue({}) },
      liveSession: {
        create: jest.fn().mockResolvedValue({ id: 9 }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const service = new LiveService(
      prisma as never,
      { get: () => undefined } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      filer as never,
    );
    services.push(service);
    const sent: string[] = [];
    const socket: LiveSocket = {
      ws: { readyState: 1, send: (t: string) => sent.push(t) } as never,
      customerId: 7,
      recordingFor: null,
    };
    service.addSocket(socket);
    return { service, prisma, socket, sent, filer };
  }

  const services: LiveService[] = [];

  afterEach(() => {
    // Clears the 30-minute timers of recordings left running.
    for (const s of services.splice(0)) s.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it('refuses past the daily request limit', async () => {
    const { service, prisma } = setup(requestsPerDay());
    await expect(
      service.startRecording(7, { type: 'BUG' }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(prisma.liveSession.create).not.toHaveBeenCalled();
  });

  it('records with no AI and files a RECORD request of its type when it stops', async () => {
    const write = jest
      .spyOn(LiveRecording.prototype, 'write')
      .mockImplementation(() => undefined);
    const { service, prisma, socket, sent, filer } = setup();
    const { sessionId } = await service.startRecording(7, {
      type: 'BUG',
      summary: 'Save spins',
      details: 'On the ledger',
    });
    expect(sessionId).toBe(9);
    expect(prisma.liveSession.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ mode: 'RECORD', customerId: 7 }),
    });

    service.onMessage(socket, { type: 'rec-start', sessionId: 9 });
    expect(socket.recordingFor).toBe(9);
    service.onBinary(socket, Buffer.from('chunk'));
    expect(write).toHaveBeenCalledTimes(1);

    // Someone else's socket never writes into it.
    const other: LiveSocket = { ...socket, customerId: 8, recordingFor: 9 };
    service.onBinary(other, Buffer.from('x'));
    expect(write).toHaveBeenCalledTimes(1);

    service.onMessage(socket, { type: 'rec-end', sessionId: 9 });
    service.stop(7, 9);
    // The recording is finished in the background: wait for its last write.
    for (let i = 0; i < 200 && !prisma.requestVideo.update.mock.calls.length; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(sent.some((t) => t.includes('"ended"'))).toBe(true);
    // Shown as "Writing up…" while it is processed (no request row yet).
    expect(prisma.liveSession.update).toHaveBeenCalledWith({
      where: { id: 9 },
      data: expect.objectContaining({ status: 'PROCESSING' }),
    });
    // Nothing reached the disk (the write is mocked) and nothing was said: ONE request from
    // what they typed, through the filer, with the whole (missing) video as its piece.
    expect(filer.file).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'RECORD',
        type: 'BUG',
        summary: 'Save spins',
        request: 'On the ledger',
        scope: { customerId: 7, bookId: 3, companyId: null },
        video: expect.objectContaining({ liveSessionId: 9, startSec: 0 }),
      }),
    );
    expect(prisma.requestVideo.update).toHaveBeenCalledWith({
      where: { id: 31 },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
  });

  it('a live session cannot start while a recording runs', async () => {
    const { service } = setup();
    await service.startRecording(7, { type: 'FEATURE' });
    (service as unknown as { assistant: unknown }).assistant = {
      enabled: true,
      isOverLimit: () => Promise.resolve(false),
    };
    (service as unknown as { config: unknown }).config = { get: () => 'key' };
    await expect(
      service.start(7, { sdp: 'v=0' }),
    ).rejects.toThrow(/Stop your screen recording/);
  });
});
