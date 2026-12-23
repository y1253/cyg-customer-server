import { QboCallError } from './qbo-system.client';
import { QuickBooksSyncService } from './quickbooks-sync.service';

/** step11 part 3 (2026-11-26): custom fields / classes refused, and the existing bank account. */
describe('QuickBooksSyncService — step11 part 3', () => {
  const scope = { customerId: 1, bookId: 2, companyId: 3 };

  it('sends the transaction again without the custom fields QuickBooks refused', async () => {
    const update = jest
      .fn()
      .mockRejectedValueOnce(
        new QboCallError(400, 'Invalid CustomField DefinitionId'),
      )
      .mockResolvedValue({});
    const query = jest.fn().mockResolvedValue({
      Account: [{ Id: '50', Name: 'Office Expense', AccountType: 'Expense' }],
    });
    const rowUpdate = jest.fn().mockResolvedValue({});
    const service = new QuickBooksSyncService(
      { bankTransaction: { update: rowUpdate } } as never,
      { query, update } as never,
      {} as never,
    );
    const row = {
      id: 10,
      qboId: '77',
      qboType: 'Purchase',
      statement: {
        plaidAccount: {
          id: 11,
          kind: 'BANK',
          accountName: 'TD 4562',
          qboAccountId: '35',
        },
      },
    };
    const family = {
      rowId: 10,
      externalId: 'p1',
      date: '2026-11-20',
      cents: -1000,
      name: null,
      description: 'X',
      kind: 'BANK',
      plaidAccountId: 11,
      lines: [{ category: 'Office Expense', cents: 1000, description: null }],
      fields: [{ ref: '1', value: 'Job 42' }],
    };
    const cache = {
      accounts: new Map(),
      entities: new Map(),
      types: {},
      classes: new Map(),
    };
    await (
      service as never as { push: (...a: unknown[]) => Promise<void> }
    ).push(3, scope, row, family, 'h', cache);
    expect(update).toHaveBeenCalledTimes(2);
    const bodies = update.mock.calls.map((c) => (c as unknown[])[3]);
    expect(bodies[0]).toHaveProperty('CustomField');
    expect(bodies[1]).not.toHaveProperty('CustomField');
    const saved = (rowUpdate.mock.calls[0] as [{ data: unknown }])[0].data;
    expect(saved).toMatchObject({ qboId: '77', qboError: null });
  });

  it('finds the QuickBooks bank account by name and proves it by the transactions', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const prisma = {
      plaidAccount: {
        findUnique: jest.fn().mockResolvedValue({
          accountName: 'TD 4562',
          mask: '4562',
          kind: 'BANK',
          item: { institutionName: 'TD Canada Trust' },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      bankTransaction: {
        findMany: jest.fn().mockResolvedValue(
          [-1000, -2500, 4000, -700].map((n) => ({
            amount: n / 100,
            postingDate: new Date(`${today}T00:00:00Z`),
            pendingDate: null,
          })),
        ),
      },
    };
    const query = jest.fn((_c: number, q: string) => {
      if (q.includes("AccountType = 'Bank'"))
        return Promise.resolve({
          Account: [
            { Id: '35', Name: 'TD Chequing', AcctNum: '1234562' },
            { Id: '36', Name: 'TD Savings', AcctNum: null },
          ],
        });
      if (q.includes('from Purchase'))
        return Promise.resolve({
          Purchase: [
            { TxnDate: today, TotalAmt: 10, AccountRef: { value: '35' } },
            { TxnDate: today, TotalAmt: 25, AccountRef: { value: '35' } },
            { TxnDate: today, TotalAmt: 7, AccountRef: { value: '36' } },
          ],
        });
      if (q.includes('from Deposit'))
        return Promise.resolve({
          Deposit: [
            {
              TxnDate: today,
              TotalAmt: 40,
              DepositToAccountRef: { value: '35' },
            },
          ],
        });
      return Promise.resolve({});
    });
    const service = new QuickBooksSyncService(
      prisma as never,
      { query } as never,
      {} as never,
    );
    const cache = {
      accounts: new Map(),
      entities: new Map(),
      types: {},
      classes: new Map(),
    };
    const id = await (
      service as never as {
        matchBankAccount: (...a: unknown[]) => Promise<string | null>;
      }
    ).matchBankAccount(3, scope, 11, cache);
    expect(id).toBe('35');
    // 2026-12-22: a disconnected bank does not hold its account.
    expect(prisma.plaidAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          shared: true,
          item: { bookId: 2, deletedAt: null },
        }) as unknown,
      }),
    );
  });

  it('keeps a sent row in the account it is in after the bank is changed (request #46)', async () => {
    const service = new QuickBooksSyncService(
      {} as never,
      {} as never,
      {} as never,
    );
    const accountOf = (qboId: string | null) =>
      (
        service as never as {
          bankAccountId: (...a: unknown[]) => Promise<string>;
        }
      ).bankAccountId(
        3,
        scope,
        {
          qboId,
          qboRefs: { bank: { id: '35', kind: 'BANK' } },
          statement: { plaidAccount: { id: 11, qboAccountId: '40' } },
        },
        {},
      );
    await expect(accountOf('77')).resolves.toBe('35');
    await expect(accountOf(null)).resolves.toBe('40');
  });
});

/** step12 (2026-12-23): requests #48 / #49 and the stuck push of company 93. */
describe('QuickBooksSyncService — step12', () => {
  const scope = { customerId: 1, bookId: 2, companyId: 3 };
  const date = new Date('2026-11-13T00:00:00Z');
  type Any = (...a: unknown[]) => Promise<unknown>;
  const call = (s: QuickBooksSyncService, m: string) =>
    (s as never as Record<string, Any>)[m].bind(s);

  it('sends new rows before refused ones, and a refused one not again at once', async () => {
    const prisma = {
      book: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ customerId: 1, companyId: 3, deletedAt: null }),
      },
      quickBooksAccount: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ updateQuickbooks: date, lastError: null }),
      },
      bankTransaction: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            [1, 2, 3].map((id) => ({ id, qboError: id < 3 ? 'x' : null })),
          ),
      },
    };
    const service = new QuickBooksSyncService(
      prisma as never,
      {} as never,
      { typeContext: jest.fn().mockResolvedValue({}) } as never,
    );
    const sent: number[] = [];
    Object.assign(service, {
      removeOrphans: () => Promise.resolve(0),
      syncLinkedGroups: () => Promise.resolve(),
      subNamesOf: () => Promise.resolve({ names: new Map(), own: new Set() }),
      linkedAnswers: () => Promise.resolve({ taxCodeOf: new Map() }),
      familyOf: (r: { id: number }) => ({
        rowId: r.id,
        date: '2026-11-13',
        cents: -100,
        kind: 'BANK',
        lines: [],
      }),
      push: (
        _c: unknown,
        _s: unknown,
        r: { id: number },
        _f: unknown,
        hash: string,
      ) => {
        sent.push(r.id);
        if (r.id < 3)
          (
            service as never as {
              refused: Map<number, { hash: string; at: number }>;
            }
          ).refused.set(r.id, { hash, at: Date.now() });
        return Promise.resolve();
      },
    });
    await call(service, 'runBook')(2);
    expect(sent).toEqual([3, 1, 2]);
    await call(service, 'runBook')(2);
    expect(sent).toEqual([3, 1, 2, 3]);
  });

  it('updates a deposit by its own line ids, never adding lines', async () => {
    const before = process.env.QBO_DEPOSIT_UPDATES;
    delete process.env.QBO_DEPOSIT_UPDATES;
    const update = jest
      .fn()
      .mockResolvedValue({ Deposit: { TotalAmt: 41.39 } });
    const query = jest.fn().mockResolvedValue({
      Deposit: [{ Id: '129', Line: [{ Id: '1', Amount: 41.39 }] }],
    });
    const service = new QuickBooksSyncService(
      {} as never,
      { query, update } as never,
      {} as never,
    );
    await expect(
      call(service, 'write')(3, 'Deposit', '129', {
        Line: [{ Amount: 41.39 }],
      }),
    ).rejects.toThrow('on hold');
    expect(update).not.toHaveBeenCalled();
    process.env.QBO_DEPOSIT_UPDATES = 'on';
    await call(service, 'write')(3, 'Deposit', '129', {
      Line: [{ Amount: 41.39 }],
    });
    expect(update).toHaveBeenCalledWith(
      3,
      'Deposit',
      '129',
      { Line: [{ Amount: 41.39, Id: '1' }] },
      false,
    );
    if (before === undefined) delete process.env.QBO_DEPOSIT_UPDATES;
    else process.env.QBO_DEPOSIT_UPDATES = before;
  });

  it('links a bank row QuickBooks already has in that account instead of adding it', async () => {
    const mirror = (id: number, bank: string) => ({
      id,
      postingDate: date,
      qboId: `9${id}`,
      qboRefs: { bank: { id: bank, kind: 'CREDIT_CARD' } },
    });
    const tx = {
      transactionAttachment: { updateMany: jest.fn() },
      bankTransaction: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          amount: -5,
          offsetAccount: 'Meals',
          splits: [],
        }),
        delete: jest.fn(),
        update: jest.fn(),
      },
    };
    const findMany = jest
      .fn()
      .mockResolvedValue([mirror(7, '66'), mirror(8, '33')]);
    const service = new QuickBooksSyncService(
      {
        bankTransaction: { findMany },
        $transaction: (f: (t: unknown) => unknown) => f(tx),
      } as never,
      {} as never,
      {} as never,
    );
    const row = {
      id: 50,
      qboId: null,
      externalId: 'plaid-1',
      amount: -5,
      postingDate: date,
      pendingDate: null,
      description: 'LIPAS',
      statementId: 4,
      position: 1,
      statement: {
        accountName: 'TD 5943',
        plaidAccount: { id: 23, qboAccountId: '33', accountName: 'TD 5943' },
      },
    };
    await expect(
      call(service, 'takeExisting')(3, scope, row, {}),
    ).resolves.toBe(true);
    expect(tx.bankTransaction.delete).toHaveBeenCalledWith({
      where: { id: 50 },
    });
    const [arg] = tx.bankTransaction.update.mock.calls[0] as [
      { where: unknown; data: unknown },
    ];
    expect(arg.where).toEqual({ id: 8 });
    expect(arg.data).toMatchObject({
      externalId: 'plaid-1',
      statementId: 4,
      debitAccount: 'Meals',
      creditAccount: 'TD 5943',
      qboHash: 'pulled',
    });
  });

  describe('separatePayee', () => {
    const refs = (mix = false) => ({
      payee: { name: 'BP', subNameId: 9, mix, id: '64', type: 'Vendor' },
      accounts: { Office: '67' },
    });
    const run = async (history: 'ALL' | 'NEW') => {
      const rowUpdate = jest.fn();
      const subUpdate = jest.fn();
      const create = jest.fn().mockResolvedValue({ Vendor: { Id: '700' } });
      const service = new QuickBooksSyncService(
        {
          bankTransaction: {
            findMany: jest.fn().mockResolvedValue([
              { id: 1, name: 'BP', subNameId: 5, qboRefs: refs() },
              { id: 2, name: 'BP', subNameId: 5, qboRefs: refs(true) },
              {
                id: 3,
                name: 'BP',
                subNameId: 5,
                qboRefs: { ...refs(), locked: true },
              },
            ]),
            update: rowUpdate,
          },
          subName: { updateMany: subUpdate },
          ledgerName: { findFirst: jest.fn().mockResolvedValue(null) },
        } as never,
        { query: jest.fn().mockResolvedValue({}), create } as never,
        {} as never,
      );
      jest.spyOn(service, 'syncSoon').mockImplementation(() => undefined);
      const result = await service.separatePayee(
        scope,
        { id: '64', type: 'Vendor', name: 'BP' },
        [{ id: 5, name: 'BP - Office' }],
        history,
      );
      return { result, rowUpdate, subUpdate, create };
    };

    it('ALL: the rows are sent again under a payee of their own', async () => {
      const { result, rowUpdate, subUpdate, create } = await run('ALL');
      expect(create).toHaveBeenCalledWith(3, 'Vendor', {
        DisplayName: 'BP - Office',
      });
      expect(result).toEqual({ names: ['BP - Office'], moved: 1, locked: 1 });
      expect(rowUpdate).toHaveBeenCalledTimes(1);
      expect(rowUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          qboRefs: { payee: null, accounts: { Office: '67' } },
          qboHash: null,
        },
      });
      expect(subUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            qboId: '700',
            qboType: 'Vendor',
          }) as unknown,
        }),
      );
    });

    it('NEW: the rows keep the old payee under the sub-name they have now', async () => {
      const { result, rowUpdate } = await run('NEW');
      expect(result).toEqual({ names: ['BP - Office'], moved: 0, locked: 0 });
      const [first] = rowUpdate.mock.calls[0] as [
        { data: { qboRefs: unknown } },
      ];
      expect(first.data.qboRefs).toMatchObject({
        payee: { id: '64', subNameId: 5 },
      });
      expect(first.data).not.toHaveProperty('qboHash');
    });
  });
});

/** step11 part 5 (2026-11-29): a name / sub-name is linked to its QuickBooks payee. */
describe('QuickBooksSyncService — the payee link', () => {
  const scope = { customerId: 1, bookId: 2, companyId: 3 };
  const cache = () => ({
    accounts: new Map(),
    entities: new Map(),
    types: {},
    classes: new Map(),
  });
  type EntityFor = (...a: unknown[]) => Promise<{ id: string; type: string }>;

  function setup(
    sub: Record<string, unknown> | null,
    vendors: Record<string, unknown>[],
  ) {
    const subUpdate = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      subName: {
        findFirst: jest.fn().mockResolvedValue(sub),
        updateMany: subUpdate,
      },
      ledgerName: { findFirst: jest.fn().mockResolvedValue({ group: null }) },
    };
    const query = jest.fn((_c: number, q: string) => {
      const byId = /from Vendor where Id = '(\w+)'/.exec(q);
      if (byId)
        return Promise.resolve({
          Vendor: vendors.filter((v) => v.Id === byId[1]),
        });
      const byName = /from (\w+) where DisplayName = '(.*)' MAXRESULTS 1/.exec(
        q,
      );
      if (byName && byName[1] === 'Vendor')
        return Promise.resolve({
          Vendor: vendors.filter((v) => v.DisplayName === byName[2]),
        });
      return Promise.resolve({});
    });
    const update = jest.fn().mockResolvedValue({});
    const create = jest.fn().mockResolvedValue({ Vendor: { Id: '501' } });
    const service = new QuickBooksSyncService(
      prisma as never,
      { query, update, create } as never,
      {} as never,
    );
    const entityFor = (
      service as never as { entityFor: EntityFor }
    ).entityFor.bind(service);
    return { entityFor, update, create, subUpdate };
  }

  it('uses the linked vendor and renames it to the sub-name', async () => {
    const { entityFor, update, create, subUpdate } = setup(
      {
        name: 'Walmart - Office',
        qboId: '40',
        qboType: 'Vendor',
        fields: null,
      },
      [{ Id: '40', DisplayName: 'Walmart - Supplies' }],
    );
    const entity = await entityFor(
      3,
      scope,
      'Walmart - Office',
      true,
      cache(),
      {
        subNameId: 9,
      },
    );
    expect(entity).toEqual({ id: '40', type: 'Vendor' });
    expect(update).toHaveBeenCalledWith(3, 'Vendor', '40', {
      DisplayName: 'Walmart - Office',
    });
    expect(create).not.toHaveBeenCalled();
    // step11 part 8: the rename is remembered, so it is not renamed again.
    expect(subUpdate).toHaveBeenCalledWith({
      where: { id: 9, bookId: 2 },
      data: {
        qboId: '40',
        qboType: 'Vendor',
        qboLinkedAs: 'Walmart - Office',
        group: 'SUPPLIER',
      },
    });
  });

  it('step11 part 8: never renames a payee linked under another label of ours', async () => {
    const { entityFor, update } = setup(
      {
        name: 'Agence de mobilite - Auto Expenses',
        qboId: '47',
        qboType: 'Vendor',
        qboLinkedAs: 'Agence de mobilite - Auto Expenses',
        fields: null,
      },
      [{ Id: '47', DisplayName: 'Agence de mobilite durable montreal' }],
    );
    const entity = await entityFor(
      3,
      scope,
      'Agence de mobilite - Auto Expenses',
      true,
      cache(),
      { subNameId: 9 },
    );
    expect(entity).toEqual({ id: '47', type: 'Vendor' });
    expect(update).not.toHaveBeenCalled();
  });

  it('makes a new vendor with the profile and saves the link', async () => {
    const { entityFor, create, subUpdate } = setup(
      {
        name: 'Walmart - Office',
        qboId: null,
        qboType: null,
        fields: [{ kind: 'PHONE', label: '', value: '+15145550100' }],
      },
      [],
    );
    const entity = await entityFor(
      3,
      scope,
      'Walmart - Office',
      true,
      cache(),
      {
        subNameId: 9,
      },
    );
    expect(entity).toEqual({ id: '501', type: 'Vendor' });
    expect(create).toHaveBeenCalledWith(3, 'Vendor', {
      DisplayName: 'Walmart - Office',
      PrimaryPhone: { FreeFormNumber: '+15145550100' },
    });
    expect(subUpdate).toHaveBeenCalledWith({
      where: { id: 9, bookId: 2 },
      data: {
        qboId: '501',
        qboType: 'Vendor',
        qboLinkedAs: 'Walmart - Office',
        group: 'SUPPLIER',
      },
    });
  });
});

/** step11 part 7 (2026-11-30): a pushed row keeps its QuickBooks payee and accounts. */
describe('QuickBooksSyncService — kept payee and accounts', () => {
  const scope = { customerId: 1, bookId: 2, companyId: 3 };
  type RefsFor = (...a: unknown[]) => Promise<{
    refs: { entity: unknown; accountIds: Map<string, string> };
    stored: unknown;
  }>;

  function setup() {
    const query = jest.fn((_c: number, q: string) =>
      Promise.resolve(
        q.startsWith('select * from Account')
          ? {
              Account: [
                { Id: '67', Name: 'Office Expense', AccountType: 'Expense' },
                { Id: '43', Name: 'Office expenses', AccountType: 'Expense' },
              ],
            }
          : {},
      ),
    );
    const create = jest.fn().mockResolvedValue({ Account: { Id: '90' } });
    const service = new QuickBooksSyncService(
      {} as never,
      { query, create } as never,
      {} as never,
    );
    const s = service as never as Record<string, unknown>;
    s.bankAccountId = jest.fn().mockResolvedValue('12');
    const entityFor = jest
      .fn()
      .mockResolvedValue({ id: '285', type: 'Vendor' });
    s.entityFor = entityFor;
    const refsFor = (s.refsFor as RefsFor).bind(service);
    const cache = () => ({
      accounts: new Map(),
      entities: new Map(),
      types: {},
      classes: new Map(),
      locations: new Map(),
      customers: new Map(),
    });
    return { refsFor, entityFor, create, cache };
  }

  const family = (category: string) => ({
    cents: -2298,
    name: 'abc office equipment - Office Expense',
    lines: [{ category, cents: 2298, description: null }],
  });
  const row = (subNameId: number, qboRefs: unknown) => ({
    id: 1,
    name: 'abc office equipment',
    subNameId,
    qboRefs,
  });
  const kept = {
    payee: {
      name: 'abc office equipment',
      subNameId: 336,
      mix: false,
      id: '200000513',
      type: 'Vendor',
    },
    accounts: { 'Office expenses': '67' },
  };

  it('keeps the vendor and account a merge re-keyed', async () => {
    const { refsFor, entityFor, cache } = setup();
    const { refs, stored } = await refsFor(
      3,
      scope,
      row(336, kept),
      family('Office expenses'),
      cache(),
    );
    expect(refs.entity).toEqual({ id: '200000513', type: 'Vendor' });
    expect(entityFor).not.toHaveBeenCalled();
    // our "Office expenses" still posts to QuickBooks' "Office Expense" (67), not 43
    expect(refs.accountIds.get('Office expenses')).toBe('67');
    expect(stored).toEqual(kept);
  });

  it('resolves anew by the exact name when the category or sub-name changed', async () => {
    const { refsFor, entityFor, cache } = setup();
    const { refs, stored } = await refsFor(
      3,
      scope,
      row(335, kept),
      family('Office Expense'),
      cache(),
    );
    expect(entityFor).toHaveBeenCalled();
    expect(refs.entity).toEqual({ id: '285', type: 'Vendor' });
    expect(refs.accountIds.get('Office Expense')).toBe('67');
    expect(stored).toMatchObject({
      payee: { subNameId: 335, id: '285' },
      accounts: { 'Office Expense': '67' },
    });
  });

  it('never posts a look-alike to its twin — a new account is made', async () => {
    const { refsFor, create, cache } = setup();
    const { refs } = await refsFor(
      3,
      scope,
      row(336, null),
      family('Offices Expense'),
      cache(),
    );
    expect(refs.accountIds.get('Offices Expense')).toBe('90');
    expect(create).toHaveBeenCalledWith(3, 'Account', {
      Name: 'Offices Expense',
      AccountType: 'Expense',
    });
  });
});

/** step8 (2026-12-03): a linked name renamed here renames its QuickBooks payee, push on or off. */
describe('QuickBooksSyncService — renameLinked', () => {
  const scope = { customerId: 1, bookId: 2, companyId: 3 };
  const make = (opts: {
    file?: { lastError: string | null } | null;
    sub?: Record<string, unknown> | null;
    entities?: Record<string, Array<Record<string, unknown>>>;
  }) => {
    const subUpdate = jest.fn().mockResolvedValue({});
    const renamePayee = jest.fn().mockResolvedValue({});
    const query = jest.fn((_c: number, q: string) => {
      const type = /from (\w+)/.exec(q)?.[1] ?? '';
      const list = opts.entities?.[type] ?? [];
      const id = /Id = '(\d+)'/.exec(q)?.[1];
      const name = /DisplayName = '([^']*)'/.exec(q)?.[1];
      return Promise.resolve({
        [type]: list.filter(
          (e) => (!id || e.Id === id) && (!name || e.DisplayName === name),
        ),
      });
    });
    const service = new QuickBooksSyncService(
      {
        quickBooksAccount: {
          findUnique: jest
            .fn()
            .mockResolvedValue(
              opts.file === undefined ? { lastError: null } : opts.file,
            ),
        },
        subName: {
          findFirst: jest.fn().mockResolvedValue(opts.sub ?? null),
          update: subUpdate,
        },
      } as never,
      { query, renamePayee } as never,
      {} as never,
    );
    jest.spyOn(service, 'syncSoon').mockImplementation(() => undefined);
    return { service, renamePayee, subUpdate };
  };
  const linkedSub = {
    id: 9,
    name: 'Walmart - Office Supplies',
    qboId: '11',
    qboType: 'Vendor',
  };

  it('renames the linked payee by its id and remembers the new spelling', async () => {
    const { service, renamePayee, subUpdate } = make({
      sub: linkedSub,
      entities: { Vendor: [{ Id: '11', DisplayName: 'Walmart - Office' }] },
    });
    await expect(
      service.renameLinked(scope, { subNameId: 9 }),
    ).resolves.toEqual({ renamed: true });
    expect(renamePayee).toHaveBeenCalledWith(
      3,
      'Vendor',
      '11',
      'Walmart - Office Supplies',
    );
    expect(subUpdate).toHaveBeenCalledWith({
      where: { id: 9 },
      data: { qboLinkedAs: 'Walmart - Office Supplies' },
    });
  });

  it('says so when QuickBooks already has the new name', async () => {
    const { service, renamePayee } = make({
      sub: linkedSub,
      entities: {
        Vendor: [
          { Id: '11', DisplayName: 'Walmart - Office' },
          { Id: '12', DisplayName: 'Walmart - Office Supplies' },
        ],
      },
    });
    const res = await service.renameLinked(scope, { subNameId: 9 });
    expect(res).toMatchObject({ renamed: false });
    expect(renamePayee).not.toHaveBeenCalled();
  });

  it('nothing linked, or no QuickBooks file = null (the old way decides)', async () => {
    const unlinked = make({ sub: { ...linkedSub, qboId: null } });
    await expect(
      unlinked.service.renameLinked(scope, { subNameId: 9 }),
    ).resolves.toBeNull();
    const noFile = make({ file: null, sub: linkedSub });
    await expect(
      noFile.service.renameLinked(scope, { subNameId: 9 }),
    ).resolves.toBeNull();
  });

  it('a reconnect is reported, not attempted', async () => {
    const { service, renamePayee } = make({
      file: { lastError: 'invalid_grant' },
      sub: linkedSub,
    });
    await expect(
      service.renameLinked(scope, { subNameId: 9 }),
    ).resolves.toMatchObject({ renamed: false });
    expect(renamePayee).not.toHaveBeenCalled();
  });
});
