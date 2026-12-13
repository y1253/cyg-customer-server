import type { PrismaService } from '../prisma/prisma.service';
import { CHANNELS } from '../assistant/assistant-prompt';
import { toolsFor, WRITE_TOOL_NAMES } from '../assistant/assistant-tools';
import {
  cleanSummary,
  DEDUPE_MS,
  featureStatusText,
  mayAddRequest,
  statusTarget,
  SUMMARY_MAX,
  TYPED_PER_DAY,
} from './feature-requests.store';
import { RequestFilerService } from './request-filer.service';

describe('request_feature tool (step12e)', () => {
  it('is offered on every channel and counted as a write', () => {
    for (const channel of CHANNELS) {
      expect(toolsFor(channel).map((t) => t.name)).toContain('request_feature');
    }
    expect(WRITE_TOOL_NAMES.has('request_feature')).toBe(true);
  });
});

const scope = { customerId: 7, bookId: 3, companyId: null };

/** A filer over a fake Prisma: `open` = the open requests the AI is shown. */
function filerMock(opts: {
  recent?: { featureRequestId: number } | null;
  open?: Array<{ id: number; summary: string; request: string }>;
  aiAnswer?: string;
  linked?: boolean;
}) {
  const created: Array<Record<string, unknown>> = [];
  const links: Array<Record<string, unknown>> = [];
  const prisma = {
    featureRequestCustomer: {
      findFirst: jest.fn().mockResolvedValue(opts.recent ?? null),
      findUnique: jest
        .fn()
        .mockResolvedValue(opts.linked ? { featureRequestId: 4 } : null),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        links.push(data);
        return Promise.resolve({});
      }),
    },
    featureRequest: {
      findMany: jest.fn().mockResolvedValue(opts.open ?? []),
      findUnique: jest.fn().mockResolvedValue({ status: 'PLANNED' }),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return Promise.resolve({ id: 99 });
      }),
      findUniqueOrThrow: jest.fn(({ where }: { where: { id: number } }) =>
        Promise.resolve({
          summary: where.id === 99 ? 'New one' : 'Existing',
          customers: [{ customerId: 7 }, { customerId: 8 }],
        }),
      ),
    },
    requestVideo: {
      create: jest.fn().mockResolvedValue({ id: 31 }),
    },
  };
  const openai = {
    configured: true,
    chat: jest.fn().mockResolvedValue(opts.aiAnswer ?? '{"matchId":null,"reason":""}'),
  };
  const queue = {
    enqueue: jest.fn().mockResolvedValue(undefined),
    recompute: jest.fn().mockResolvedValue(undefined),
  };
  const filer = new RequestFilerService(
    prisma as unknown as PrismaService,
    openai as never,
    { get: () => undefined } as never,
    queue as never,
  );
  return { filer, prisma, openai, queue, created, links };
}

const input = {
  scope,
  conversationId: 12,
  channel: 'BOT',
  messageId: 40,
  type: 'BUG' as const,
  request: 'When I press Save on the ledger nothing happens',
  summary: 'Ledger save does nothing',
};

describe('RequestFilerService (step8)', () => {
  it('no open request alike → a new request, its first link, queued', async () => {
    const { filer, created, queue, openai } = filerMock({});
    const saved = await filer.file(input);
    expect(saved).toEqual({ id: 99, summary: 'New one', joined: false, videoId: null });
    expect(openai.chat).not.toHaveBeenCalled(); // nothing to compare with
    expect(created[0]).toMatchObject({
      type: 'BUG',
      summary: 'Ledger save does nothing',
      customers: {
        create: expect.objectContaining({
          customerId: 7,
          bookId: 3,
          conversationId: 12,
          messageId: 40,
          channel: 'BOT',
          notifiedStatus: 'OPEN',
        }),
      },
    });
    expect(queue.enqueue).toHaveBeenCalledWith(99, 'BUG');
    expect(queue.recompute).toHaveBeenCalled();
  });

  it('the AI finds the same open request → the customer joins it, with the video', async () => {
    const { filer, created, links, prisma, queue } = filerMock({
      open: [{ id: 4, summary: 'Save broken', request: 'x' }],
      aiAnswer: '{"matchId":4,"reason":"same"}',
    });
    const saved = await filer.file({
      ...input,
      video: { liveSessionId: 5, startSec: 12.4, endSec: 40 },
    });
    expect(saved).toEqual({ id: 4, summary: 'Existing', joined: true, videoId: 31 });
    expect(created).toHaveLength(0);
    expect(queue.enqueue).not.toHaveBeenCalled();
    // 2026-12-12: told only about the NEXT change, not the status they joined at.
    expect(links[0]).toMatchObject({
      featureRequestId: 4,
      customerId: 7,
      notifiedStatus: 'PLANNED',
    });
    expect(prisma.requestVideo.create).toHaveBeenCalledWith({
      data: {
        featureRequestId: 4,
        liveSessionId: 5,
        customerId: 7,
        startSec: 12,
        endSec: 40,
      },
      select: { id: true },
    });
    // Only open requests of the same type are compared.
    expect(prisma.featureRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { type: 'BUG', status: { in: ['OPEN', 'VIEWED', 'PLANNED'] } },
      }),
    );
  });

  it('a customer already on it is not linked twice', async () => {
    const { filer, links } = filerMock({
      open: [{ id: 4, summary: 'Save broken', request: 'x' }],
      aiAnswer: '{"matchId":4,"reason":"same"}',
      linked: true,
    });
    expect((await filer.file(input)).id).toBe(4);
    expect(links).toHaveLength(0);
  });

  it('an id the AI made up, or an AI failure, files a new request', async () => {
    const made = filerMock({
      open: [{ id: 4, summary: 'Save broken', request: 'x' }],
      aiAnswer: '{"matchId":77,"reason":""}',
    });
    expect((await made.filer.file(input)).id).toBe(99);
    const failed = filerMock({ open: [{ id: 4, summary: 's', request: 'x' }] });
    failed.openai.chat.mockRejectedValue(new Error('down'));
    expect((await failed.filer.file(input)).id).toBe(99);
  });

  it('the same conversation within minutes is the same request (no AI call)', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const { filer, prisma, openai, created } = filerMock({
      recent: { featureRequestId: 4 },
      linked: true,
    });
    const saved = await filer.file(input, now);
    expect(saved.id).toBe(4);
    expect(saved.joined).toBe(false);
    expect(openai.chat).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
    const { where } = prisma.featureRequestCustomer.findFirst.mock.calls[0][0] as {
      where: { createdAt: unknown };
    };
    expect(where.createdAt).toEqual({ gte: new Date(now.getTime() - DEDUPE_MS) });
  });

  it('falls back to the request text when the title is blank', async () => {
    const { filer, created } = filerMock({});
    await filer.file({ ...input, summary: '  ' });
    expect(created[0].summary).toBe(input.request);
  });
});

describe('mayAddRequest', () => {
  it('counts the customer’s typed and recorded links of the last day', async () => {
    const count = jest.fn().mockResolvedValue(TYPED_PER_DAY);
    const prisma = { featureRequestCustomer: { count } } as unknown as PrismaService;
    expect(await mayAddRequest(prisma, 7)).toBe(false);
    const [arg] = count.mock.calls[0] as [{ where: { channel: unknown; customerId: number } }];
    expect(arg.where).toMatchObject({ customerId: 7, channel: { in: ['FORM', 'RECORD'] } });
  });
});

describe('feature request helpers', () => {
  it('cleanSummary folds whitespace and clips to the column', () => {
    expect(cleanSummary('  a\n b  ')).toBe('a b');
    expect(cleanSummary('x'.repeat(500))).toHaveLength(SUMMARY_MAX);
  });

  it('featureStatusText says each status and adds the staff note only when there is one', () => {
    expect(featureStatusText('DONE', 'GST filing', null)).toContain(
      'now available: GST filing.',
    );
    expect(featureStatusText('DONE', 'GST filing', ' See the Taxes tab. ')).toMatch(
      /GST filing\. See the Taxes tab\.$/,
    );
    expect(featureStatusText('VIEWED', 'GST filing', null)).toContain('has seen');
    expect(featureStatusText('PLANNED', 'GST filing', null)).toContain('is planned');
    expect(featureStatusText('DECLINED', 'GST filing', 'Sorry.')).toMatch(
      /won't be building .*GST filing\. Sorry\.$/,
    );
  });

  it('statusTarget follows the preferred contact, else texts back the phone that asked', () => {
    const email = { channel: 'EMAIL', to: 'a@b.c' };
    const none = { channel: null, to: null };
    expect(
      statusTarget({ channel: 'SMS', peer: '+15145550000' }, true, email),
    ).toEqual({ channel: 'EMAIL', to: 'a@b.c' });
    expect(
      statusTarget({ channel: 'BOT', peer: null }, true, {
        channel: 'SMS',
        to: '+15145551111',
      }),
    ).toEqual({ channel: 'SMS', to: '+15145551111' });
    expect(
      statusTarget({ channel: 'SMS', peer: '+15145550000' }, true, none),
    ).toEqual({ channel: 'SMS', to: '+15145550000' });
    expect(
      statusTarget({ channel: 'SMS', peer: '+15145550000' }, false, none),
    ).toBeNull();
    expect(statusTarget({ channel: 'BOT', peer: null }, true, none)).toBeNull();
  });
});
