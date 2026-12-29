import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Subject } from 'rxjs';
import { FeatureRequestsService } from './feature-requests.service';
import type { OutboundMissed } from '../voice/voice-calls.service';

const PHONE = '+15145551111';

/** 2026-12-13: a request's own contact method, the status call and its fallback. */
function setup(opts: {
  customer?: {
    email: string | null;
    phoneE164: string | null;
    preferredContact: string | null;
  };
  link?: { id: number } | null;
  canCall?: boolean;
  callResult?: { callSid: string } | { error: string };
  smsOutcome?: string;
}) {
  const customer = opts.customer ?? {
    email: 'a@b.c',
    phoneE164: PHONE,
    preferredContact: 'CALL',
  };
  const prisma = {
    customer: {
      findUnique: jest.fn().mockResolvedValue(customer),
      findFirst: jest.fn().mockResolvedValue(customer),
    },
    featureRequestCustomer: {
      findUnique: jest
        .fn()
        .mockResolvedValue(opts.link === undefined ? { id: 4 } : opts.link),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    aiConversation: { findUnique: jest.fn().mockResolvedValue(null) },
    liveSession: { findMany: jest.fn().mockResolvedValue([]) },
    requestVideo: { findMany: jest.fn().mockResolvedValue([]) },
    book: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const messenger = {
    smsConfigured: true,
    send: jest.fn().mockResolvedValue(opts.smsOutcome ?? 'sent'),
  };
  const schedules = {
    logText: jest.fn().mockResolvedValue(undefined),
    email: jest.fn().mockResolvedValue(null),
  };
  const missed = new Subject<OutboundMissed>();
  const voice = {
    outboundMissed$: missed,
    canCall: jest.fn().mockResolvedValue(opts.canCall ?? true),
    callCustomer: jest
      .fn()
      .mockResolvedValue(opts.callResult ?? { callSid: 'CA1' }),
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
  return { service, prisma, messenger, schedules, voice, missed };
}

const link = (contactMethod: string | null) => ({
  id: 4,
  featureRequestId: 9,
  customerId: 7,
  bookId: 3,
  companyId: null,
  conversationId: null,
  contactMethod,
  notifiedStatus: 'PLANNED',
  featureRequest: { summary: 'GST filing', staffNote: null },
});

type Notify = (
  l: unknown,
  status: string | null,
  noCall?: boolean,
  comments?: string[],
  chat?: string[],
) => Promise<string | null>;
const notifyOf = (s: FeatureRequestsService) =>
  (s as unknown as { notify: Notify }).notify.bind(s);

describe('FeatureRequestsService.setContact', () => {
  it('saves the method on their own link, null = back to their account', async () => {
    const { service, prisma } = setup({});
    // The list after the save is empty here (no link rows mocked), so the answer 404s.
    await service.setContact(7, 9, 'SMS').catch(() => undefined);
    expect(prisma.featureRequestCustomer.update).toHaveBeenCalledWith({
      where: { id: 4 },
      data: { contactMethod: 'SMS' },
    });
    await service.setContact(7, 9, null).catch(() => undefined);
    expect(prisma.featureRequestCustomer.update).toHaveBeenLastCalledWith({
      where: { id: 4 },
      data: { contactMethod: null },
    });
  });

  it('refuses a request that is not theirs', async () => {
    const { service } = setup({ link: null });
    await expect(service.setContact(7, 9, 'EMAIL')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('needs a phone for a call or a text, an email for an email', async () => {
    const noPhone = setup({
      customer: { email: 'a@b.c', phoneE164: null, preferredContact: null },
    });
    await expect(noPhone.service.setContact(7, 9, 'CALL')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(noPhone.service.setContact(7, 9, 'SMS')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    const noEmail = setup({
      customer: { email: null, phoneE164: PHONE, preferredContact: null },
    });
    await expect(noEmail.service.setContact(7, 9, 'EMAIL')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('a status update by the request’s method', () => {
  it('CALL places a REQUEST_UPDATE call and remembers it', async () => {
    const { service, voice, prisma, messenger } = setup({});
    expect(await notifyOf(service)(link('CALL'), 'PLANNED')).toBeNull();
    expect(voice.callCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: 'REQUEST_UPDATE',
        peer: PHONE,
        scope: { customerId: 7, bookId: 3, companyId: null },
      }),
    );
    expect(prisma.featureRequestCustomer.update).toHaveBeenCalledWith({
      where: { id: 4 },
      data: { notifyCallSid: 'CA1' },
    });
    expect(messenger.send).not.toHaveBeenCalled();
  });

  it('follows the account when the request has no method of its own', async () => {
    const { service, voice } = setup({});
    await notifyOf(service)(link(null), 'PLANNED');
    expect(voice.callCustomer).toHaveBeenCalled();
  });

  it('a call that cannot be placed is a text instead', async () => {
    const { service, messenger } = setup({ callResult: { error: 'plan' } });
    expect(await notifyOf(service)(link('CALL'), 'PLANNED')).toBeNull();
    expect(messenger.send).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'SMS', to: PHONE }),
    );
  });

  it('a refused text falls back to an email', async () => {
    const { service, schedules } = setup({ smsOutcome: 'opted-out' });
    expect(await notifyOf(service)(link('SMS'), 'VIEWED')).toBeNull();
    expect(schedules.email).toHaveBeenCalledWith('a@b.c', expect.anything());
  });

  it('step8 (2026-12-20): a team comment is texted with the link, never phoned', async () => {
    const { service, messenger, voice } = setup({});
    expect(
      await notifyOf(service)(link('CALL'), null, true, ['Fixed on Monday']),
    ).toBeNull();
    expect(voice.callCustomer).not.toHaveBeenCalled();
    expect(messenger.send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'SMS',
        body: 'CYG Finance: our team wrote about your request — GST filing: "Fixed on Monday" Reply or see it here: https://cygfinance.com/dashboard/building-together?request=9&chat=1',
      }),
    );
  });

  it('step8 (2026-12-20): a status call speaks the comments without the link', async () => {
    const { service, voice, schedules } = setup({});
    await notifyOf(service)(link('CALL'), 'PLANNED', false, ['Next week']);
    const script = (voice.callCustomer.mock.calls[0][0] as { script: string }).script;
    expect(script).toContain('Next week');
    expect(script).not.toContain('http');
    await notifyOf(service)(link('EMAIL'), 'DONE');
    expect(schedules.email).toHaveBeenCalledWith(
      'a@b.c',
      expect.objectContaining({
        text: expect.stringMatching(/Reply or see it here: https:\/\/cygfinance\.com\/dashboard\/building-together\?request=9&chat=1$/),
      }),
    );
  });

  it('step11 (2026-12-28): a private team message is texted with the reply link, never phoned', async () => {
    const { service, messenger, voice } = setup({});
    expect(
      await notifyOf(service)(link('CALL'), null, true, [], ['Does it work now?']),
    ).toBeNull();
    expect(voice.callCustomer).not.toHaveBeenCalled();
    expect(messenger.send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'SMS',
        body: 'CYG Finance: a message from our team about your request — GST filing: "Does it work now?" Reply here: https://cygfinance.com/dashboard/building-together?request=9&chat=1',
      }),
    );
  });

  it('EMAIL sends an email, never a call', async () => {
    const { service, schedules, voice } = setup({});
    await notifyOf(service)(link('EMAIL'), 'DONE');
    expect(schedules.email).toHaveBeenCalled();
    expect(voice.callCustomer).not.toHaveBeenCalled();
  });

  it('an unanswered status call is sent again as a text', async () => {
    const { service, prisma, messenger, voice, missed } = setup({});
    prisma.featureRequestCustomer.findFirst.mockResolvedValue(link('CALL'));
    service.onModuleInit();
    missed.next({
      runId: null,
      aiRunId: null,
      callSid: 'CA1',
      purpose: 'REQUEST_UPDATE',
      status: 'no-answer',
    });
    await new Promise((r) => setImmediate(r));
    expect(prisma.featureRequestCustomer.updateMany).toHaveBeenCalledWith({
      where: { id: 4, notifyCallSid: 'CA1' },
      data: { notifyCallSid: null },
    });
    expect(voice.callCustomer).not.toHaveBeenCalled();
    expect(messenger.send).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'SMS', to: PHONE }),
    );
  });

  it('ignores a schedule’s missed call', async () => {
    const { service, prisma, missed } = setup({});
    service.onModuleInit();
    missed.next({
      runId: 5,
      aiRunId: null,
      callSid: 'CA2',
      purpose: 'ACCOUNT_STATUS',
      status: 'no-answer',
    });
    await new Promise((r) => setImmediate(r));
    expect(prisma.featureRequestCustomer.findFirst).not.toHaveBeenCalled();
  });
});
