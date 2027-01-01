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
    const fetchMock = jest.fn().mockResolvedValue({ ok: false, status: 502 });
    global.fetch = fetchMock;
    await expect(
      service({ id: 1 }).forward('x', 't', raw, [1, 1]),
    ).rejects.toThrow('502');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('tries again while the internal API restarts', async () => {
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce({ ok: false, status: 502 })
      .mockResolvedValue({ ok: true });
    global.fetch = fetchMock;
    expect(await service({ id: 1 }).forward('x', 't', raw, [1, 1, 1])).toBe(
      true,
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not repeat an update that was refused', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: false, status: 400 });
    global.fetch = fetchMock;
    await expect(
      service({ id: 1 }).forward('x', 't', raw, [1, 1]),
    ).rejects.toThrow('400');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
