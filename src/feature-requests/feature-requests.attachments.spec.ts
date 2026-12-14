/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- jest mock call args */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { FeatureRequestsService } from './feature-requests.service';

/** 2026-12-13: files on a typed request — on THEIR link, in R2, never half-sent. */
function setup(opts: { joinedLinkId?: number; existing?: number } = {}) {
  const linkId = opts.joinedLinkId ?? 50;
  const prisma = {
    featureRequestCustomer: {
      findMany: jest.fn().mockResolvedValue([]),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: linkId }),
      findUnique: jest.fn().mockResolvedValue({
        id: linkId,
        _count: { attachments: opts.existing ?? 0 },
      }),
      count: jest.fn().mockResolvedValue(0),
    },
    featureRequestAttachment: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      findFirst: jest.fn(),
      delete: jest.fn().mockResolvedValue({}),
    },
    customer: {
      findUnique: jest.fn().mockResolvedValue({ preferredContact: null }),
    },
    liveSession: { findMany: jest.fn().mockResolvedValue([]) },
    requestVideo: { findMany: jest.fn().mockResolvedValue([]) },
    book: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const filer = { file: jest.fn().mockResolvedValue({ id: 9 }) };
  const storage = {
    putFile: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const service = new FeatureRequestsService(
    prisma as never,
    {} as never,
    {} as never,
    filer as never,
    {} as never,
    storage as never,
    {} as never,
    {} as never,
  );
  return { service, prisma, filer, storage };
}

const file = (name: string) => ({
  path: `/nonexistent/${name}`,
  originalname: name,
  size: 1234,
});

describe('FeatureRequestsService — request files', () => {
  it('stores each file, files the request, and puts the rows on THEIR link', async () => {
    const { service, prisma, filer, storage } = setup({ joinedLinkId: 77 });
    await service
      .createForCustomer(7, { summary: 'Export to PDF' }, [
        file('a.pdf'),
        file('b.png'),
      ])
      .catch(() => undefined); // the view lookup has no rows in this mock
    expect(storage.putFile).toHaveBeenCalledTimes(2);
    expect(storage.putFile.mock.calls[0][0]).toMatch(/^requests\/7\/.+\.pdf$/);
    expect(filer.file).toHaveBeenCalled();
    expect(
      prisma.featureRequestCustomer.findUniqueOrThrow,
    ).toHaveBeenCalledWith({
      where: {
        featureRequestId_customerId: { featureRequestId: 9, customerId: 7 },
      },
      select: { id: true },
    });
    const rows =
      prisma.featureRequestAttachment.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      featureRequestCustomerId: 77,
      filename: 'a.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1234,
    });
  });

  it('a filing failure removes the files it already stored', async () => {
    const { service, filer, storage } = setup();
    filer.file.mockRejectedValue(new Error('db down'));
    await expect(
      service.createForCustomer(7, { summary: 'x' }, [file('a.pdf')]),
    ).rejects.toThrow('db down');
    expect(storage.delete).toHaveBeenCalledWith(
      storage.putFile.mock.calls[0][0],
    );
  });

  it('refuses a type off the list before storing or filing anything', async () => {
    const { service, filer, storage } = setup();
    await expect(
      service.createForCustomer(7, { summary: 'x' }, [file('setup.exe')]),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.putFile).not.toHaveBeenCalled();
    expect(filer.file).not.toHaveBeenCalled();
  });

  it('adding later keeps the link at 10 files', async () => {
    const { service, storage } = setup({ existing: 9 });
    await expect(
      service.addAttachments(7, 9, [file('a.pdf'), file('b.pdf')]),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.putFile).not.toHaveBeenCalled();
  });

  it('adding to a request they never asked → 404', async () => {
    const { service, prisma } = setup();
    prisma.featureRequestCustomer.findUnique.mockResolvedValue(null);
    await expect(
      service.addAttachments(7, 9, [file('a.pdf')]),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('removing: only their own file, the row then the R2 object', async () => {
    const { service, prisma, storage } = setup();
    prisma.featureRequestAttachment.findFirst.mockResolvedValue(null);
    await expect(service.removeAttachment(7, 3)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.featureRequestAttachment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 3, link: { customerId: 7 } } }),
    );
    prisma.featureRequestAttachment.findFirst.mockResolvedValue({
      id: 3,
      storageKey: 'requests/7/x.pdf',
      mimeType: 'application/pdf',
      filename: 'x.pdf',
    });
    await service.removeAttachment(7, 3);
    expect(prisma.featureRequestAttachment.delete).toHaveBeenCalledWith({
      where: { id: 3 },
    });
    expect(storage.delete).toHaveBeenCalledWith('requests/7/x.pdf');
  });
});
