import { CustomerLocationService } from './customer-location.service';

function setup(recent: { id: number } | null) {
  const prisma = {
    customerLocation: {
      findFirst: jest.fn().mockResolvedValue(recent),
      create: jest.fn().mockResolvedValue({ id: 1 }),
    },
  };
  const service = new CustomerLocationService(prisma as never);
  return { prisma, service };
}

describe('CustomerLocationService.create', () => {
  it('saves a row with the ip and user agent trimmed', async () => {
    const { prisma, service } = setup(null);
    const saved = await service.create(
      7,
      { latitude: 45.5, longitude: -73.56, accuracy: 20 },
      '1.2.3.4',
      'x'.repeat(600),
    );
    expect(saved).toBe(true);
    const data = prisma.customerLocation.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      customerId: 7,
      latitude: 45.5,
      longitude: -73.56,
      accuracy: 20,
      ip: '1.2.3.4',
    });
    expect(data.userAgent).toHaveLength(512);
  });

  it('writes nothing when one was saved in the last minute', async () => {
    const { prisma, service } = setup({ id: 3 });
    const saved = await service.create(
      7,
      { latitude: 1, longitude: 2 },
      undefined,
      undefined,
    );
    expect(saved).toBe(false);
    expect(prisma.customerLocation.create).not.toHaveBeenCalled();
  });

  it('stores missing accuracy / ip / user agent as null', async () => {
    const { prisma, service } = setup(null);
    await service.create(7, { latitude: 1, longitude: 2 }, undefined, undefined);
    expect(prisma.customerLocation.create.mock.calls[0][0].data).toMatchObject({
      accuracy: null,
      ip: null,
      userAgent: null,
    });
  });
});
