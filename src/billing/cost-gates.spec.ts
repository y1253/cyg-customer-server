import type { ConfigService } from '@nestjs/config';
import { AssistantService } from '../assistant/assistant.service';
import { IntakeAgentService } from '../assistant/intake-agent.service';
import { AttachmentProcessorService } from '../bookkeeping/attachment-processor.service';
import type { SubscriptionService } from './subscription.service';

/** 2026-12-28: at the cost limit nothing that costs starts (each place asks `costStop`). */
const STOP = "You've used all of this month's plan.";
const subs = (stopped: number[]) =>
  ({
    state: jest.fn().mockResolvedValue({ active: true }),
    costStop: jest.fn((id: number) =>
      Promise.resolve(stopped.includes(id) ? STOP : null),
    ),
  }) as unknown as SubscriptionService;
const none = {} as never;

describe('the assistant', () => {
  const assistant = (stopped: number[]) =>
    new AssistantService(
      { aiMessage: { count: jest.fn().mockResolvedValue(0) } } as never,
      { get: () => undefined } as unknown as ConfigService,
      none,
      none,
      none,
      none,
      none,
      undefined,
      undefined,
      subs(stopped),
    );

  it('says the fixed line at the limit, and is free to answer under it', async () => {
    expect(await assistant([7]).limitLine(7)).toBe(STOP);
    expect(await assistant([7]).isOverLimit(7)).toBe(true);
    expect(await assistant([]).limitLine(7)).toBeNull();
  });
});

describe('texts and emails', () => {
  const conversation = {
    id: 1,
    customerId: 7,
    bookId: 3,
    companyId: null,
    bookChosen: true,
  };
  const intake = () => {
    const save = jest.fn().mockResolvedValue({});
    const respond = jest.fn();
    const service = new IntakeAgentService(
      {
        aiConversation: {
          findFirst: jest.fn().mockResolvedValue(conversation),
        },
        book: {
          findFirst: jest.fn().mockResolvedValue({ id: 3, companyId: null }),
        },
      } as never,
      none,
      none,
      { save, respond, enabled: true, fileLabel: () => 'Sent a file' } as never,
      undefined,
      undefined,
      subs([7]),
    );
    return { service, save, respond };
  };

  it.each([
    ['SMS', null],
    ['EMAIL', STOP],
  ] as const)(
    '%s: the message is kept, no AI, reply %p',
    async (channel, reply) => {
      const { service, save, respond } = intake();
      const out = await service.agent(7, {
        channel,
        peer: '+15145550100',
        text: 'What did I spend?',
        attachmentIds: [],
      } as never);
      expect(out).toMatchObject({ reply, fileText: false });
      expect(save).toHaveBeenCalledWith(
        conversation,
        'USER',
        'What did I spend?',
        {
          attachmentIds: [],
        },
      );
      expect(respond).not.toHaveBeenCalled();
    },
  );
});

describe('the file queue', () => {
  it('leaves out the files of a customer at the limit, and nobody waits for them', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([{ customerId: 7 }, { customerId: 8 }])
      .mockResolvedValueOnce([]);
    const service = new AttachmentProcessorService(
      {
        transactionAttachment: {
          findMany,
          findFirst: jest.fn().mockResolvedValue({ customerId: 7 }),
        },
      } as never,
      none,
      none,
      none,
      none,
      none,
      undefined,
      undefined,
      undefined,
      subs([7]),
    );
    await service.sweep();
    const [query] = findMany.mock.calls[1] as [{ where: unknown }];
    expect(query.where).toMatchObject({ customerId: { notIn: [7] } });
    expect(await service.waitUntilRead([1])).toBe(false);
  });
});
