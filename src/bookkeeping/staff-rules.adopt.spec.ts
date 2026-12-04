import { StaffRulesService } from './staff-rules.service';

/** step8 part 2: a QuickBooks payee with no transactions gets its linked book name. */
describe('StaffRulesService.adoptPayee', () => {
  const scope = { customerId: 1, bookId: 99, companyId: 93 };
  const make = (over: { linkedName?: string; linkedSub?: string } = {}) => {
    const prisma = {
      ledgerName: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            over.linkedName ? { name: over.linkedName } : null,
          ),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      subName: {
        findFirst: jest
          .fn()
          .mockResolvedValue(over.linkedSub ? { name: over.linkedSub } : null),
      },
      customerNameGroup: { findFirst: jest.fn(), findMany: jest.fn() },
    };
    const tax = {
      addName: jest.fn((_s: unknown, n: string) => Promise.resolve(n)),
    };
    const qbo = {
      livePayees: jest.fn().mockResolvedValue([
        { id: '7', type: 'Customer', name: 'New client' },
        { id: '8', type: 'Vendor', name: 'Agence-mix' },
      ]),
    };
    const svc = new StaffRulesService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      tax as never,
      {} as never,
      qbo as never,
    );
    return { svc, prisma, tax };
  };

  it('makes the name by hand and links it, its group from QuickBooks', async () => {
    const { svc, prisma, tax } = make();
    await expect(svc.adoptPayee(scope, '7')).resolves.toEqual({
      name: 'New client',
    });
    expect(tax.addName).toHaveBeenCalledWith(scope, 'New client', null);
    expect(prisma.ledgerName.updateMany).toHaveBeenCalledWith({
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      where: expect.objectContaining({ bookId: 99, name: 'New client' }),
      data: {
        qboId: '7',
        qboType: 'Customer',
        qboLinkedAs: 'New client',
        group: 'CUSTOMER',
      },
    });
  });

  it('answers what is already linked (twice = once)', async () => {
    const { svc, tax } = make({ linkedSub: 'Walmart - Office' });
    await expect(svc.adoptPayee(scope, '7')).resolves.toEqual({
      name: 'Walmart - Office',
    });
    expect(tax.addName).not.toHaveBeenCalled();
  });

  it('refuses a "-mix" payee and one QuickBooks does not have', async () => {
    const { svc } = make();
    await expect(svc.adoptPayee(scope, '8')).rejects.toThrow(
      /several categories/,
    );
    await expect(svc.adoptPayee(scope, '99')).rejects.toThrow(/no such payee/);
  });
});
