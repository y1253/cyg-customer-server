import { BankFeedsService } from './bank-feeds.service';

/** step9 (2026-12-23): a company bank's webhook is passed on to the internal API as it came. */
describe('BankFeedsService.forward', () => {
  const service = (companyItem: { id: number } | null) => {
    const prisma = {
      companyBankItem: { findUnique: jest.fn().mockResolvedValue(companyItem) },
    };
    const config = { get: () => 'http://internal.test/api/' };
    return new BankFeedsService(
      prisma as never,
      {} as never,
      {} as never,
      config as never,
      {} as never,
    );
  };
  const raw = Buffer.from('{"item_id":"x",  "webhook_code":"SYNC"}');
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it("leaves a customer's own bank alone", async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    expect(await service(null).forward('x', 't', raw)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes on a company bank's with the same bytes and signature", async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchMock;
    expect(await service({ id: 1 }).forward('x', 'signed', raw)).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      { headers: Record<string, string>; body: Uint8Array },
    ];
    expect(url).toBe('http://internal.test/api/plaid/webhook');
    expect(init.headers['plaid-verification']).toBe('signed');
    expect(Buffer.from(init.body).equals(raw)).toBe(true);
  });

  it('says so when the internal API refuses it', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 502 });
    await expect(service({ id: 1 }).forward('x', 't', raw)).rejects.toThrow(
      '502',
    );
  });
});
