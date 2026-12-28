import type { ConfigService } from '@nestjs/config';
import type { MailService } from '../mail/mail.service';
import type { CustomerMessenger } from '../messaging/customer-messenger.service';
import type { PrismaService } from '../prisma/prisma.service';
import { FREE_AI_FEATURES, FREE_TEXT_PURPOSES } from './entitlement.util';
import { SubscriptionService } from './subscription.service';

/** 2026-12-28: the trial and paid customers are each limited by USAGE or by COST. */
type By = 'USAGE' | 'COST';

function setup(o: {
  trialBy?: By;
  paidBy?: By;
  paid?: boolean;
  /** AI, texts, calls in USD. */
  cost?: [number, number, number];
  texts?: number;
  transactions?: number;
  ownCost?: number | null;
}) {
  const [ai, texts, calls] = o.cost ?? [0, 0, 0];
  const plan = {
    monthlyTransactionLimit: 1000,
    warnPercent: 80,
    trialTransactions: 100,
    trialTexts: 15,
    trialCallMinutes: 20,
    trialLimitBy: o.trialBy ?? 'USAGE',
    paidLimitBy: o.paidBy ?? 'USAGE',
    trialCostUsd: '2.00',
    monthlyCostUsd: '10.00',
  };
  const row = {
    customerId: 7,
    status: o.paid ? 'ACTIVE' : 'NONE',
    everPaid: !!o.paid,
    freeForever: false,
    freeUntil: null,
    trialStartedAt: new Date('2026-12-01T00:00:00Z'),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    transactionLimit: null,
    costLimitUsd: o.ownCost ?? null,
    warnedMonth: null,
    limitMonth: null,
    trialEndedNotifiedAt: null,
  };
  const sum = (v: number) =>
    jest.fn().mockResolvedValue({ _sum: { costUsd: v } });
  const prisma = {
    subscriptionPlan: { upsert: jest.fn().mockResolvedValue(plan) },
    customerSubscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    transactionUsage: {
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { transactions: o.transactions ?? 0 } }),
    },
    aiUsage: { aggregate: sum(ai) },
    commMessage: {
      aggregate: sum(texts),
      count: jest.fn().mockResolvedValue(o.texts ?? 0),
    },
    commCall: {
      aggregate: sum(calls),
      findMany: jest.fn().mockResolvedValue([]),
    },
    customer: {
      findFirst: jest.fn().mockResolvedValue({
        email: 'a@b.c',
        phoneE164: null,
        preferredContact: 'EMAIL',
        name: 'Dana',
      }),
    },
  };
  const send = jest.fn().mockResolvedValue(undefined);
  const service = new SubscriptionService(
    prisma as unknown as PrismaService,
    { get: () => undefined } as unknown as ConfigService,
    {} as CustomerMessenger,
    { send } as unknown as MailService,
  );
  const allowText = (purpose: string) =>
    (
      service as unknown as {
        allowText(id: number, p: string): Promise<boolean>;
      }
    ).allowText(7, purpose);
  return { service, prisma, send, allowText };
}

describe('limit by usage / by cost, set apart for the trial and paid customers', () => {
  it.each<[By, By, boolean, By]>([
    ['USAGE', 'USAGE', false, 'USAGE'],
    ['USAGE', 'USAGE', true, 'USAGE'],
    ['COST', 'USAGE', false, 'COST'],
    ['COST', 'USAGE', true, 'USAGE'],
    ['USAGE', 'COST', false, 'USAGE'],
    ['USAGE', 'COST', true, 'COST'],
    ['COST', 'COST', false, 'COST'],
    ['COST', 'COST', true, 'COST'],
  ])('trial %s, paid %s: paid=%s → %s', async (trialBy, paidBy, paid, by) => {
    const { service } = setup({ trialBy, paidBy, paid, cost: [0.5, 0, 0] });
    const s = await service.state(7);
    expect(s.active).toBe(true);
    expect(s.limitBy).toBe(by);
    expect(!!s.cost).toBe(by === 'COST');
    expect(!!s.trial).toBe(by === 'USAGE' && !paid);
    expect(!!s.monthly).toBe(by === 'USAGE' && paid);
  });

  it('a trial by cost is over at its amount, whatever its counts', async () => {
    const under = setup({ trialBy: 'COST', texts: 99, cost: [1, 0.5, 0.4] });
    expect(await under.service.state(7)).toMatchObject({
      reason: 'TRIAL',
      cost: { percent: 95, reached: false, resetsAt: null },
    });
    const over = setup({ trialBy: 'COST', cost: [1, 0.5, 0.5] });
    expect(await over.service.state(7)).toMatchObject({
      active: false,
      reason: 'TRIAL_USED',
      cost: { percent: 100, reached: true },
    });
    await expect(over.service.assertActive(7)).rejects.toMatchObject({
      status: 402,
    });
  });

  it('a paid customer at the limit stays open, but nothing that costs runs', async () => {
    const { service, allowText } = setup({
      paidBy: 'COST',
      paid: true,
      cost: [8, 1, 1],
    });
    expect((await service.assertActive(7)).cost).toMatchObject({
      reached: true,
    });
    expect(await service.remainingTransactions(7)).toBe(0);
    expect(await service.callMinutesLeft(7)).toBe(0);
    expect(await service.costStop(7)).toContain('resets on');
    expect(await allowText('AI_SCHEDULE')).toBe(false);
    expect(await allowText('LOGIN_CODE')).toBe(true);
    // The answer of a turn that began under the limit still goes out.
    expect(await allowText('ASSISTANT_REPLY')).toBe(true);
    await expect(service.assertUnderCost(7)).rejects.toMatchObject({
      status: 429,
    });
    await expect(service.assertCanAddTransactions(7)).rejects.toMatchObject({
      status: 429,
    });
  });

  it('under the limit no count applies', async () => {
    const { service } = setup({
      paidBy: 'COST',
      paid: true,
      transactions: 50_000,
      cost: [1, 0, 0],
    });
    expect(await service.remainingTransactions(7)).toBe(
      Number.POSITIVE_INFINITY,
    );
    expect(await service.callMinutesLeft(7)).toBeNull();
    expect(await service.costStop(7)).toBeNull();
  });

  it('their own USD limit replaces the plan’s', async () => {
    const { service } = setup({
      paidBy: 'COST',
      paid: true,
      ownCost: 40,
      cost: [10, 0, 0],
    });
    expect((await service.state(7)).cost).toMatchObject({
      percent: 25,
      reached: false,
    });
  });

  it('leaves out our own costs', async () => {
    const { service, prisma } = setup({ paidBy: 'COST', paid: true });
    await service.state(7);
    const where = (m: jest.Mock) =>
      (m.mock.calls[0] as [{ where: Record<string, unknown> }])[0].where;
    expect(where(prisma.aiUsage.aggregate).feature).toEqual({
      notIn: [...FREE_AI_FEATURES],
    });
    expect(where(prisma.commMessage.aggregate).purpose).toEqual({
      notIn: [...FREE_TEXT_PURPOSES],
    });
    expect(where(prisma.commCall.aggregate).purpose).toEqual({
      not: 'PROSPECT',
    });
  });

  it('never gives the customer an amount: state, 429 and notice', async () => {
    const { service, send } = setup({
      paidBy: 'COST',
      paid: true,
      cost: [12.34, 0, 0],
    });
    const s = await service.state(7);
    expect(Object.keys(s.cost!).sort()).toEqual([
      'percent',
      'reached',
      'resetsAt',
      'warn',
    ]);
    const err: unknown = await service
      .assertCanAddTransactions(7)
      .catch((e: unknown) => e);
    const body = (err as { getResponse(): unknown }).getResponse();
    await service.notices(7);
    expect(send).toHaveBeenCalledTimes(1);
    const said = JSON.stringify([s, body, send.mock.calls]);
    expect(said).not.toMatch(/\$|12\.34|usd/i);
  });
});
