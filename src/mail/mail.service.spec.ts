import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { CUSTOMER_SYSTEM_TOKEN_TYPE, MailService } from './mail.service';

/** step11 (2026-12-24): mail is handed to the internal API, never sent from here. */
describe('MailService (customer → internal system-mail)', () => {
  const secret = 'test-secret';
  const config = (env: Record<string, string>) =>
    ({ get: (k: string) => env[k] }) as unknown as ConfigService;
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('posts multipart with a customer-system token, kind and files', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    global.fetch = jest.fn((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(new Response('{}', { status: 202 }));
    }) as unknown as typeof fetch;
    const mail = new MailService(
      config({
        CUSTOMER_JWT_SECRET: secret,
        INTERNAL_API_URL: 'http://internal.test/api/',
      }),
    );
    await mail.send({
      kind: 'AGENT',
      to: 'ana@x.com',
      subject: 'Your report',
      text: 'Hi',
      attachments: [
        {
          filename: 'r.pdf',
          content: Buffer.from('%PDF'),
          contentType: 'application/pdf',
        },
      ],
    });
    expect(calls[0].url).toBe('http://internal.test/api/system-mail/send');
    const auth = (calls[0].init.headers as Record<string, string>)
      .Authorization;
    const claims = new JwtService({ secret }).verify<{ typ: string }>(
      auth.replace('Bearer ', ''),
    );
    expect(claims.typ).toBe(CUSTOMER_SYSTEM_TOKEN_TYPE);
    const form = calls[0].init.body as FormData;
    expect(form.get('kind')).toBe('AGENT');
    expect(form.get('to')).toBe('ana@x.com');
    expect(form.get('fromName')).toBe('CYG Finance');
    expect((form.get('files') as File).name).toBe('r.pdf');
  });

  it('defaults to NOTIFICATION and throws with the reason on a refusal', async () => {
    let kind: unknown;
    global.fetch = jest.fn((_url: string, init: RequestInit) => {
      kind = (init.body as FormData).get('kind');
      return Promise.resolve(
        new Response(
          JSON.stringify({ message: 'NOTIFICATION_ADDRESS is not set' }),
          {
            status: 503,
          },
        ),
      );
    }) as unknown as typeof fetch;
    const mail = new MailService(config({ CUSTOMER_JWT_SECRET: secret }));
    await expect(
      mail.send({ to: 'a@x.com', subject: 's', text: 't' }),
    ).rejects.toThrow('answered 503: NOTIFICATION_ADDRESS is not set');
    expect(kind).toBe('NOTIFICATION');
  });

  it('is not configured without the shared secret', async () => {
    const mail = new MailService(config({}));
    expect(mail.configured).toBe(false);
    await expect(
      mail.send({ to: 'a@x.com', subject: 's', text: 't' }),
    ).rejects.toThrow('CUSTOMER_JWT_SECRET');
  });
});
