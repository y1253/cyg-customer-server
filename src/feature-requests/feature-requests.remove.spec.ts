import { NotFoundException } from '@nestjs/common';
import {
  FeatureRequestsService,
  removablePieceKeys,
} from './feature-requests.service';

/** 2026-12-12: a customer deletes their request — the whole request, or only their link. */
function serviceWith(
  links: { id: number; customerId: number; request: string }[],
  pieces: {
    videoKey: string | null;
    liveSession: { videoKey: string | null };
  }[] = [],
  files: string[] = [],
) {
  const tx = {
    featureRequestCustomer: {
      findMany: jest.fn().mockResolvedValue(links),
      delete: jest.fn().mockResolvedValue({}),
    },
    featureRequest: {
      delete: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    requestVideo: { findMany: jest.fn().mockResolvedValue(pieces) },
    featureRequestAttachment: {
      findMany: jest
        .fn()
        .mockResolvedValue(files.map((storageKey) => ({ storageKey }))),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const queue = { recompute: jest.fn().mockResolvedValue(undefined) };
  const storage = { delete: jest.fn().mockResolvedValue(undefined) };
  const service = new FeatureRequestsService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    queue as never,
    storage as never,
    {} as never,
  );
  return { service, tx, queue, storage };
}

describe('FeatureRequestsService.removeForCustomer', () => {
  it('the only one who asked → the request goes, with its cut pieces (not the session video)', async () => {
    const { service, tx, queue, storage } = serviceWith(
      [{ id: 1, customerId: 7, request: 'mine' }],
      [
        {
          videoKey: 'live/7/5-r9.mp4',
          liveSession: { videoKey: 'live/7/5.mp4' },
        },
        { videoKey: 'live/7/6.mp4', liveSession: { videoKey: 'live/7/6.mp4' } },
      ],
    );
    await expect(service.removeForCustomer(7, 9)).resolves.toEqual({
      deleted: 'REQUEST',
    });
    expect(tx.featureRequest.delete).toHaveBeenCalledWith({ where: { id: 9 } });
    expect(tx.featureRequestCustomer.delete).not.toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith('live/7/5-r9.mp4');
    expect(queue.recompute).toHaveBeenCalled();
  });

  it('others asked too → only their link goes; the next person’s words take over', async () => {
    const { service, tx, queue, storage } = serviceWith([
      { id: 1, customerId: 7, request: 'mine' },
      { id: 2, customerId: 8, request: 'theirs' },
    ]);
    await expect(service.removeForCustomer(7, 9)).resolves.toEqual({
      deleted: 'LINK',
    });
    expect(tx.featureRequestCustomer.delete).toHaveBeenCalledWith({
      where: { id: 1 },
    });
    expect(tx.featureRequest.update).toHaveBeenCalledWith({
      where: { id: 9 },
      data: { request: 'theirs' },
    });
    expect(tx.featureRequest.delete).not.toHaveBeenCalled();
    expect(tx.requestVideo.findMany).not.toHaveBeenCalled(); // their video stays for staff
    expect(storage.delete).not.toHaveBeenCalled();
    expect(queue.recompute).toHaveBeenCalled();
  });

  it('a later asker leaving keeps the request’s words', async () => {
    const { service, tx } = serviceWith([
      { id: 1, customerId: 8, request: 'first' },
      { id: 2, customerId: 7, request: 'mine' },
    ]);
    await service.removeForCustomer(7, 9);
    expect(tx.featureRequestCustomer.delete).toHaveBeenCalledWith({
      where: { id: 2 },
    });
    expect(tx.featureRequest.update).not.toHaveBeenCalled();
  });

  it('not theirs → 404, nothing deleted', async () => {
    const { service, tx, queue } = serviceWith([
      { id: 1, customerId: 8, request: 'x' },
    ]);
    await expect(service.removeForCustomer(7, 9)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.featureRequest.delete).not.toHaveBeenCalled();
    expect(queue.recompute).not.toHaveBeenCalled();
  });

  it('removablePieceKeys skips missing keys and whole-session videos', () => {
    expect(
      removablePieceKeys([
        { videoKey: null, liveSession: { videoKey: 'a' } },
        { videoKey: 'a', liveSession: { videoKey: 'a' } },
        { videoKey: 'b', liveSession: { videoKey: 'a' } },
      ]),
    ).toEqual(['b']);
  });
});

describe('FeatureRequestsService.removeForCustomer — their files (2026-12-13)', () => {
  it('the only asker → every file of the request leaves R2', async () => {
    const { service, tx, storage } = serviceWith(
      [{ id: 1, customerId: 7, request: 'mine' }],
      [],
      ['requests/7/a.pdf', 'requests/7/b.png'],
    );
    await service.removeForCustomer(7, 9);
    expect(tx.featureRequestAttachment.findMany).toHaveBeenCalledWith({
      where: { link: { featureRequestId: 9 } },
      select: { storageKey: true },
    });
    expect(storage.delete).toHaveBeenCalledWith('requests/7/a.pdf');
    expect(storage.delete).toHaveBeenCalledWith('requests/7/b.png');
  });

  it('others asked too → only THEIR link’s files go', async () => {
    const { service, tx, storage } = serviceWith(
      [
        { id: 1, customerId: 8, request: 'first' },
        { id: 2, customerId: 7, request: 'mine' },
      ],
      [],
      ['requests/7/a.pdf'],
    );
    await service.removeForCustomer(7, 9);
    expect(tx.featureRequestAttachment.findMany).toHaveBeenCalledWith({
      where: { featureRequestCustomerId: 2 },
      select: { storageKey: true },
    });
    expect(storage.delete).toHaveBeenCalledWith('requests/7/a.pdf');
  });
});
