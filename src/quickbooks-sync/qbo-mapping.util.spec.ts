import {
  familyHash,
  familyLines,
  foldTaxSplits,
  inclusiveNetCents,
  ownPayeeSubNames,
  pickQboAccount,
  qboBody,
  qboEntityTypeFor,
  qboGroupOf,
  qboCategoryName,
  qboPayeeName,
  qboPayeeOf,
  qboProfileBody,
  qboProfileSame,
  qboQuote,
  qboText,
  qboTypeOf,
  repointEntity,
  type QboFamily,
} from './qbo-mapping.util';

const family = (over: Partial<QboFamily> = {}): QboFamily => ({
  rowId: 1,
  externalId: 'tx1',
  date: '2026-11-20',
  cents: -10000,
  name: 'Walmart',
  description: 'POS WALMART #12',
  kind: 'BANK',
  plaidAccountId: 7,
  lines: [{ category: 'Office Expense', cents: 10000, description: null }],
  ...over,
});

describe('familyLines', () => {
  it('keeps the remainder in the parent category, then each split', () => {
    expect(
      familyLines(
        { amount: -100, category: 'Office Expense', description: null },
        [{ amount: -30, category: 'Meals', description: 'Walmart - Meals' }],
      ),
    ).toEqual([
      { category: 'Office Expense', cents: 7000, description: null },
      { category: 'Meals', cents: 3000, description: 'Walmart - Meals' },
    ]);
  });

  it('drops a remainder of zero and zero splits', () => {
    expect(
      familyLines({ amount: 50, category: 'Sales Income', description: null }, [
        { amount: 50, category: 'Service Income', description: null },
        { amount: 0, category: 'Meals', description: null },
      ]),
    ).toEqual([{ category: 'Service Income', cents: 5000, description: null }]);
  });
});

describe('qboTypeOf', () => {
  it('money out is a Purchase, money in a Deposit — a card credit stays a Purchase', () => {
    expect(qboTypeOf({ cents: -1, kind: 'BANK' })).toBe('Purchase');
    expect(qboTypeOf({ cents: 1, kind: 'BANK' })).toBe('Deposit');
    expect(qboTypeOf({ cents: 1, kind: 'CREDIT_CARD' })).toBe('Purchase');
  });
});

describe('names and quoting', () => {
  it('maps Uncategorized to QuickBooks own accounts by direction', () => {
    expect(qboCategoryName('Uncategorized', true)).toBe(
      'Uncategorized Expense',
    );
    expect(qboCategoryName('Uncategorized', false)).toBe(
      'Uncategorized Income',
    );
  });

  it('strips the sub-account colon and caps the length', () => {
    expect(qboText('A: B\tC')).toBe('A B C');
    expect(qboText('x'.repeat(150))).toHaveLength(100);
  });

  it('escapes quotes in a query literal', () => {
    expect(qboQuote("Owner's Loan")).toBe("'Owner\\'s Loan'");
  });
});

describe('familyHash', () => {
  it('changes when a category changes, not otherwise', () => {
    const a = family();
    expect(familyHash(a)).toBe(familyHash(family()));
    expect(familyHash(a)).not.toBe(
      familyHash(
        family({
          lines: [{ category: 'Meals', cents: 10000, description: null }],
        }),
      ),
    );
  });
});

describe('qboBody', () => {
  const accountIds = new Map([
    ['Office Expense', '50'],
    ['Sales Income', '60'],
  ]);

  it('builds a Purchase with the vendor and the category account', () => {
    const body = qboBody(family(), {
      bankAccountId: '35',
      entity: { id: '9', type: 'Vendor' },
      accountIds,
    });
    expect(body).toMatchObject({
      PaymentType: 'Cash',
      AccountRef: { value: '35' },
      EntityRef: { value: '9', type: 'Vendor' },
      Line: [
        {
          Amount: 100,
          AccountBasedExpenseLineDetail: { AccountRef: { value: '50' } },
        },
      ],
    });
    expect(body).not.toHaveProperty('Credit');
  });

  it('builds a Deposit for money into a bank account', () => {
    const body = qboBody(
      family({
        cents: 2550,
        lines: [{ category: 'Sales Income', cents: 2550, description: null }],
      }),
      { bankAccountId: '35', entity: null, accountIds },
    );
    expect(body).toMatchObject({
      DepositToAccountRef: { value: '35' },
      Line: [
        { Amount: 25.5, DepositLineDetail: { AccountRef: { value: '60' } } },
      ],
    });
  });

  it('a card refund is a credit Purchase', () => {
    const body = qboBody(family({ cents: 10000, kind: 'CREDIT_CARD' }), {
      bankAccountId: '40',
      entity: null,
      accountIds,
    });
    expect(body).toMatchObject({ PaymentType: 'CreditCard', Credit: true });
  });
});

describe('qboPayeeName', () => {
  it('keeps a plain name as QuickBooks accepts it', () => {
    expect(qboPayeeName('Walmart: Store', false)).toBe('Walmart Store');
  });
  it('adds -mix to a name of several categories, within 100 characters', () => {
    expect(qboPayeeName('Walmart', true)).toBe('Walmart-mix');
    const long = qboPayeeName('x'.repeat(120), true);
    expect(long).toHaveLength(100);
    expect(long.endsWith('-mix')).toBe(true);
  });
});

describe('repointEntity (step11 part 2: a name merge moves the payee)', () => {
  const to = { id: '9', type: 'Vendor' };

  it('moves a Purchase of the old payee, keeping its SyncToken', () => {
    expect(
      repointEntity(
        'Purchase',
        { Id: '1', SyncToken: '3', EntityRef: { value: '5', name: 'Old' } },
        '5',
        to,
      ),
    ).toEqual({ SyncToken: '3', EntityRef: { value: '9', type: 'Vendor' } });
  });

  it('leaves another payee’s Purchase alone', () => {
    expect(
      repointEntity('Purchase', { EntityRef: { value: '6' } }, '5', to),
    ).toBeNull();
    expect(repointEntity('Purchase', {}, '5', to)).toBeNull();
  });

  it('a Deposit sends every line back, only the old payee’s changed', () => {
    const other = {
      Amount: 2,
      DepositLineDetail: { Entity: { value: '7', type: 'Customer' } },
    };
    const body = repointEntity(
      'Deposit',
      {
        SyncToken: '0',
        Line: [
          {
            Amount: 1,
            DepositLineDetail: {
              AccountRef: { value: '40' },
              Entity: { value: '5', type: 'Customer' },
            },
          },
          other,
        ],
      },
      '5',
      to,
    );
    expect(body).toEqual({
      SyncToken: '0',
      Line: [
        {
          Amount: 1,
          DepositLineDetail: {
            AccountRef: { value: '40' },
            Entity: { value: '9', type: 'Vendor' },
          },
        },
        other,
      ],
    });
    expect(repointEntity('Deposit', { Line: [other] }, '5', to)).toBeNull();
  });
});

describe('classes and custom fields (step11 part 3)', () => {
  const accountIds = new Map([
    ['Office Expense', '50'],
    ['Sales Income', '60'],
  ]);
  const classIds = new Map([['Montreal', '700']]);

  it('a split takes its own class, else its transaction’s', () => {
    expect(
      familyLines(
        {
          amount: -100,
          category: 'Office Expense',
          description: null,
          className: 'Montreal',
        },
        [
          {
            amount: -30,
            category: 'Meals',
            description: null,
            className: 'Laval',
          },
          { amount: -20, category: 'Meals', description: null },
        ],
      ).map((l) => l.className),
    ).toEqual(['Montreal', 'Laval', 'Montreal']);
  });

  it('puts the ClassRef on a Purchase line and the CustomField on the Purchase', () => {
    const body = qboBody(
      family({
        lines: [
          {
            category: 'Office Expense',
            cents: 10000,
            description: null,
            className: 'Montreal',
          },
        ],
        fields: [{ ref: '1', value: 'Job 42' }],
      }),
      { bankAccountId: '35', entity: null, accountIds, classIds },
    );
    expect(body).toMatchObject({
      CustomField: [
        { DefinitionId: '1', Type: 'StringType', StringValue: 'Job 42' },
      ],
      Line: [
        {
          AccountBasedExpenseLineDetail: {
            AccountRef: { value: '50' },
            ClassRef: { value: '700' },
          },
        },
      ],
    });
  });

  it('puts the ClassRef on a Deposit line; a class QuickBooks has not = none', () => {
    const body = qboBody(
      family({
        cents: 2550,
        lines: [
          {
            category: 'Sales Income',
            cents: 1550,
            description: null,
            className: 'Montreal',
          },
          {
            category: 'Sales Income',
            cents: 1000,
            description: null,
            className: 'Unknown',
          },
        ],
      }),
      { bankAccountId: '35', entity: null, accountIds, classIds },
    );
    const lines = body.Line as Array<{
      DepositLineDetail: Record<string, unknown>;
    }>;
    expect(lines[0].DepositLineDetail.ClassRef).toEqual({ value: '700' });
    expect(lines[1].DepositLineDetail).not.toHaveProperty('ClassRef');
  });

  it('leaves out what QuickBooks refused', () => {
    const body = qboBody(
      family({
        lines: [
          {
            category: 'Office Expense',
            cents: 10000,
            description: null,
            className: 'Montreal',
          },
        ],
        fields: [{ ref: '1', value: 'Job 42' }],
      }),
      { bankAccountId: '35', entity: null, accountIds, classIds },
      { classes: true, fields: true },
    );
    expect(body).not.toHaveProperty('CustomField');
    expect(JSON.stringify(body)).not.toContain('ClassRef');
  });

  it('the hash moves with a class or a field, and is the old one without them', () => {
    const plain = familyHash(family());
    expect(
      familyHash(
        family({
          lines: [
            {
              category: 'Office Expense',
              cents: 10000,
              description: null,
              className: null,
            },
          ],
        }),
      ),
    ).toBe(plain);
    expect(
      familyHash(
        family({
          lines: [
            {
              category: 'Office Expense',
              cents: 10000,
              description: null,
              className: 'Montreal',
            },
          ],
        }),
      ),
    ).not.toBe(plain);
    expect(
      familyHash(family({ fields: [{ ref: '1', value: 'Job 42' }] })),
    ).not.toBe(plain);
  });
});

describe('location and customer (step11 part 4)', () => {
  const accountIds = new Map([
    ['Office Expense', '50'],
    ['Sales Income', '60'],
  ]);
  const withCustomer = family({
    location: 'Laval',
    lines: [
      {
        category: 'Office Expense',
        cents: 10000,
        description: null,
        customerName: 'Acme',
      },
    ],
  });

  it('a split takes its own customer, else its transaction’s', () => {
    expect(
      familyLines(
        {
          amount: -100,
          category: 'Office Expense',
          description: null,
          customerName: 'Acme',
        },
        [
          {
            amount: -30,
            category: 'Meals',
            description: null,
            customerName: 'Beta',
          },
        ],
      ).map((l) => l.customerName),
    ).toEqual(['Acme', 'Beta']);
  });

  it('puts the DepartmentRef on the Purchase and the CustomerRef on its line', () => {
    const body = qboBody(withCustomer, {
      bankAccountId: '35',
      entity: null,
      accountIds,
      departmentId: '4',
      customerIds: new Map([['Acme', '90']]),
    });
    expect(body).toMatchObject({
      DepartmentRef: { value: '4' },
      Line: [
        {
          AccountBasedExpenseLineDetail: {
            AccountRef: { value: '50' },
            CustomerRef: { value: '90' },
          },
        },
      ],
    });
  });

  it('a Deposit gets the location, never a CustomerRef', () => {
    const body = qboBody(
      family({
        cents: 1000,
        location: 'Laval',
        lines: [
          {
            category: 'Sales Income',
            cents: 1000,
            description: null,
            customerName: 'Acme',
          },
        ],
      }),
      {
        bankAccountId: '35',
        entity: null,
        accountIds,
        departmentId: '4',
        customerIds: new Map([['Acme', '90']]),
      },
    );
    expect(body.DepartmentRef).toEqual({ value: '4' });
    expect(JSON.stringify(body)).not.toContain('CustomerRef');
  });

  it('leaves out what QuickBooks refused', () => {
    const body = qboBody(
      withCustomer,
      {
        bankAccountId: '35',
        entity: null,
        accountIds,
        departmentId: '4',
        customerIds: new Map([['Acme', '90']]),
      },
      { locations: true, customers: true },
    );
    expect(body).not.toHaveProperty('DepartmentRef');
    expect(JSON.stringify(body)).not.toContain('CustomerRef');
  });

  it('the hash moves with them and is the old one without them', () => {
    const plain = familyHash(family());
    expect(familyHash(withCustomer)).not.toBe(plain);
    expect(familyHash(family({ location: 'Laval' }))).not.toBe(plain);
    expect(familyHash(family({ location: null }))).toBe(plain);
  });
});

describe('step11 part 5 — the payee and its profile', () => {
  const office = { category: 'Office Expense' };
  it('a transaction under a sub-name is that sub-name, else the name', () => {
    expect(qboPayeeOf('Walmart', 'Walmart - Office Expense', [office])).toBe(
      'Walmart - Office Expense',
    );
    expect(qboPayeeOf('Walmart', null, [office, office])).toBe('Walmart');
    expect(qboPayeeOf(null, 'x', [office])).toBeNull();
  });

  it('only a transaction divided into two or more categories is "-mix"', () => {
    expect(
      qboPayeeOf('Walmart', 'Walmart - Office Expense', [
        office,
        { category: 'GST Payable' },
      ]),
    ).toBe('Walmart-mix');
  });

  it('maps the profile, and sends a removed field as empty', () => {
    const body = qboProfileBody('Vendor', [
      { kind: 'PHONE', label: '', value: '+15145550100' },
      { kind: 'PHONE', label: 'Cell', value: '+15145550199' },
      { kind: 'PHONE', label: 'Fax', value: '+15145550111' },
      { kind: 'EMAIL', label: '', value: 'a@b.com' },
      { kind: 'ADDRESS', label: '', value: '1 Main St, Montreal' },
      { kind: 'NOTE', label: 'Terms', value: 'Net 30' },
    ]);
    expect(body).toEqual({
      PrimaryPhone: { FreeFormNumber: '+15145550100' },
      Mobile: { FreeFormNumber: '+15145550199' },
      PrimaryEmailAddr: { Address: 'a@b.com' },
      BillAddr: { Line1: '1 Main St, Montreal' },
      WebAddr: { URI: '' },
      Notes: 'Fax: +15145550111\nTerms: Net 30',
    });
    expect(qboProfileBody('Employee', [])).toEqual({
      PrimaryPhone: { FreeFormNumber: '' },
      Mobile: { FreeFormNumber: '' },
      PrimaryEmailAddr: { Address: '' },
      PrimaryAddr: { Line1: '' },
    });
  });

  it('nothing is sent when QuickBooks already shows it', () => {
    const body = qboProfileBody('Customer', [
      { kind: 'EMAIL', label: '', value: 'a@b.com' },
    ]);
    const theirs = {
      DisplayName: 'Acme',
      PrimaryEmailAddr: { Address: 'a@b.com' },
    };
    expect(qboProfileSame(theirs, body)).toBe(true);
    expect(qboProfileSame({ ...theirs, Notes: 'old' }, body)).toBe(false);
  });
});

describe('step11 part 6 — one account, one vendor, tax codes, memo', () => {
  const accounts = [
    {
      id: '67',
      name: 'Office Expense',
      fqn: 'Office Expense',
      type: 'Expense',
    },
    {
      id: '43',
      name: 'Office expenses',
      fqn: 'Office expenses',
      type: 'Expense',
    },
    { id: '80', name: 'Fuel', fqn: 'Vehicle:Fuel', type: 'Expense' },
    { id: '12', name: 'Chequing', fqn: 'Chequing', type: 'Bank' },
  ];

  it('picks the exact name, then the full name, then the same account spelled another way', () => {
    expect(pickQboAccount('office expense', accounts, true)?.id).toBe('67');
    expect(pickQboAccount('Vehicle:Fuel', accounts, true)?.id).toBe('80');
    expect(pickQboAccount('Vehicle Fuel', accounts, true)?.id).toBe('80');
    // only the plural form exists → the oldest of the twins
    expect(
      pickQboAccount('Office Expenses ', accounts.slice(2), true),
    ).toBeNull();
    expect(pickQboAccount('Office expense', accounts.slice(1), true)?.id).toBe(
      '43',
    );
    expect(pickQboAccount('Offices Expense', accounts, true)?.id).toBe('43');
    expect(pickQboAccount('Chequings', accounts, true)).toBeNull();
    expect(pickQboAccount('Rent', accounts, true)).toBeNull();
  });

  it('makes a sub-name its own payee only beside another sub-name with rows', () => {
    expect([
      ...ownPayeeSubNames([
        { id: 1, nameId: 5, splitKey: '', rows: 3 },
        { id: 2, nameId: 5, splitKey: '', rows: 0 },
        { id: 3, nameId: 6, splitKey: '', rows: 2 },
        { id: 4, nameId: 6, splitKey: '', rows: 1 },
        { id: 5, nameId: 6, splitKey: 'g1', rows: 4 },
      ]),
    ]).toEqual([3, 4]);
  });

  it('folds a tax rule cut back into the taxed line it came from', () => {
    const splits = [
      { id: 20, amount: -40, splitRuleId: null, ruleSourceId: null },
      { id: 21, amount: -5, splitRuleId: 7, ruleSourceId: 1 },
      { id: 22, amount: -2, splitRuleId: 7, ruleSourceId: 20 },
      { id: 23, amount: -1, splitRuleId: 9, ruleSourceId: 1 },
    ];
    const folded = foldTaxSplits(splits, new Set([7]), () => true);
    expect(folded).toEqual([
      { id: 20, amount: -42, splitRuleId: null, ruleSourceId: null },
      { id: 23, amount: -1, splitRuleId: 9, ruleSourceId: 1 },
    ]);
    expect(foldTaxSplits(splits, new Set([7]), () => false)).toHaveLength(4);
  });

  it('sends a taxed line tax-inclusive with its code, and falls back without it', () => {
    const f = family({
      lines: [
        {
          category: 'Office Expense',
          cents: 11498,
          description: null,
          taxCode: 'GST/QST QC - 9.975',
        },
      ],
      untaxedLines: [
        { category: 'Office Expense', cents: 10000, description: null },
        { category: 'GST', cents: 1498, description: null },
      ],
    });
    const refs = {
      bankAccountId: '35',
      entity: null,
      accountIds: new Map([
        ['Office Expense', '50'],
        ['GST', '70'],
      ]),
      taxCodes: new Map([
        ['GST/QST QC - 9.975', { id: '8', rates: [5, 9.975] }],
      ]),
    };
    const body = qboBody(f, refs);
    expect(body).toMatchObject({
      GlobalTaxCalculation: 'TaxInclusive',
      Line: [
        {
          Amount: 100,
          TaxInclusiveAmt: 114.98,
          AccountBasedExpenseLineDetail: { TaxCodeRef: { value: '8' } },
        },
      ],
    });
    const plain = qboBody(f, refs, { taxes: true });
    expect(plain).not.toHaveProperty('GlobalTaxCalculation');
    expect((plain.Line as unknown[]).length).toBe(2);
    expect(inclusiveNetCents(11498, [5, 9.975])).toBe(10000);
    expect(familyHash(f)).not.toBe(
      familyHash({ ...f, lines: f.untaxedLines! }),
    );
  });

  it('puts the own description in the memo and the hash', () => {
    const body = qboBody(family({ memo: 'Toner for the office' }), {
      bankAccountId: '35',
      entity: null,
      accountIds: new Map([['Office Expense', '50']]),
    });
    expect(body.PrivateNote).toBe('Toner for the office · bank feed tx1');
    expect(familyHash(family({ memo: 'x' }))).not.toBe(familyHash(family()));
    expect(familyHash(family({ memo: null }))).toBe(familyHash(family()));
  });

  it('keeps the header QuickBooks needs when a merge moves a Purchase', () => {
    expect(
      repointEntity(
        'Purchase',
        {
          SyncToken: '3',
          PaymentType: 'Cash',
          AccountRef: { value: '35' },
          EntityRef: { value: '5' },
        },
        '5',
        { id: '9', type: 'Vendor' },
      ),
    ).toEqual({
      SyncToken: '3',
      PaymentType: 'Cash',
      AccountRef: { value: '35' },
      EntityRef: { value: '9', type: 'Vendor' },
    });
  });

  it('reads the group from the payee type, and the type from the group', () => {
    expect(qboGroupOf('Vendor', 'g4')).toBe('SUPPLIER');
    expect(qboGroupOf('Customer', 'g4')).toBe('CUSTOMER');
    expect(qboGroupOf('Employee', 'g4')).toBe('g4');
    expect(qboEntityTypeFor('CUSTOMER', true)).toBe('Customer');
    expect(qboEntityTypeFor('SUPPLIER', false)).toBe('Vendor');
    expect(qboEntityTypeFor('OTHER', false)).toBe('Customer');
  });
});
