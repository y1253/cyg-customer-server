import { NotFoundException } from '@nestjs/common';
import { Subject } from 'rxjs';
import { FeatureRequestsService } from './feature-requests.service';

/** step11 (2026-12-28): a customer's private chat with the team on a request. */
function setup(opts: { link?: { id: number; featureRequestId: number } | null } = {}) {
  const chats: {
    id: number;
    featureRequestCustomerId: number;
    direction: string;
    text: string;
    createdAt: Date;
    askerReadAt: Date | null;
    notifiedAt: Date | null;
  }[] = [];
  let nextId = 1;
  const prisma = {
    featureRequestCustomer: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          opts.link === undefined ? { id: 4, featureRequestId: 9 } : opts.link,
        ),
      findUnique: jest.fn().mockResolvedValue({
        id: 4,
        featureRequestId: 9,
        customerId: 7,
        bookId: 3,
        companyId: null,
        conversationId: null,
        contactMethod: 'CALL',
        featureRequest: { summary: 'GST filing', staffNote: null },
      }),
    },
    requestChat: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        chats.push({
          id: nextId++,
          featureRequestCustomerId: data.featureRequestCustomerId as number,
          direction: data.direction as string,
          text: data.text as string,
          createdAt: new Date(),
          askerReadAt: null,
          notifiedAt: null,
        });
        return {};
      }),
      findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (where.direction === 'OUT')
          return chats
            .filter((c) => c.direction === 'OUT' && !c.notifiedAt)
            .map((c) => ({ id: c.id, featureRequestCustomerId: c.featureRequestCustomerId }));
        if (where.notifiedAt instanceof Date)
          return chats.filter((c) => c.notifiedAt === where.notifiedAt);
        return chats;
      }),
      updateMany: jest.fn(
        async ({ where, data }: { where: { notifiedAt?: null }; data: { notifiedAt?: Date } }) => {
          if (where.notifiedAt === null && data.notifiedAt) {
            const open = chats.filter((c) => c.direction === 'OUT' && !c.notifiedAt);
            open.forEach((c) => (c.notifiedAt = data.notifiedAt as Date));
            return { count: open.length };
          }
          return { count: 0 };
        },
      ),
    },
    customer: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ email: 'a@b.c', phoneE164: '+15145551111', preferredContact: 'CALL' }),
    },
    aiConversation: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const messenger = { smsConfigured: true, send: jest.fn().mockResolvedValue('sent') };
  const schedules = { logText: jest.fn(), email: jest.fn().mockResolvedValue(null) };
  const voice = {
    outboundMissed$: new Subject(),
    canCall: jest.fn().mockResolvedValue(true),
    callCustomer: jest.fn(),
  };
  const service = new FeatureRequestsService(
    prisma as never,
    messenger as never,
    schedules as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    voice as never,
  );
  return { service, prisma, messenger, voice, chats };
}

describe('a customer’s private chat on a request', () => {
  it('writes their message as IN on their own link and answers the thread', async () => {
    const { service, prisma } = setup();
    const thread = await service.sendChatForCustomer(7, 9, '  Still broken  ');
    expect(prisma.requestChat.create).toHaveBeenCalledWith({
      data: {
        featureRequestId: 9,
        featureRequestCustomerId: 4,
        customerId: 7,
        direction: 'IN',
        text: 'Still broken',
      },
    });
    expect(thread).toEqual([
      expect.objectContaining({ direction: 'IN', text: 'Still broken' }),
    ]);
  });

  it('refuses a request they did not ask', async () => {
    const { service } = setup({ link: null });
    await expect(service.chatForCustomer(7, 9)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.sendChatForCustomer(7, 9, 'x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('the tick texts the team’s messages once, never by phone', async () => {
    const { service, chats, messenger, voice } = setup();
    chats.push(
      { id: 1, featureRequestCustomerId: 4, direction: 'OUT', text: 'Works now?', createdAt: new Date(), askerReadAt: null, notifiedAt: null },
      { id: 2, featureRequestCustomerId: 4, direction: 'OUT', text: 'Try again', createdAt: new Date(), askerReadAt: null, notifiedAt: null },
    );
    const tick = (service as unknown as { chatTick: () => Promise<void> }).chatTick.bind(service);
    await tick();
    await tick();
    expect(voice.callCustomer).not.toHaveBeenCalled();
    expect(messenger.send).toHaveBeenCalledTimes(1);
    expect(messenger.send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'SMS',
        body: expect.stringContaining('"Works now?" "Try again" Reply here: https://cygfinance.com/dashboard/building-together?request=9&chat=1'),
      }),
    );
  });
});
