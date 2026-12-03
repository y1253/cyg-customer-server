import {
  refLinkPlan,
  relinkPlan,
  wrapperQboType,
  type QboPayee,
  type RelinkTarget,
} from './qbo-relink.util';

const t = (
  id: number,
  name: string,
  qboId: string | null = null,
  qboType: string | null = null,
): RelinkTarget => ({ id, name, qboId, qboType });
const p = (id: string, type: QboPayee['type'], name: string): QboPayee => ({
  id,
  type,
  name,
});

describe('relinkPlan', () => {
  it('links an unlinked name to the payee of exactly that name, ignoring case', () => {
    expect(
      relinkPlan([t(1, '17 restaurant')], [p('9', 'Vendor', '17 Restaurant')]),
    ).toEqual([
      { id: 1, qboId: '9', qboType: 'Vendor', linkedAs: '17 Restaurant' },
    ]);
  });

  it('overwrites a wrong link — a Vendor the push made for a QuickBooks Customer', () => {
    expect(
      relinkPlan(
        [t(2, 'Ingenium', '50', 'Vendor')],
        [p('7', 'Customer', 'Ingenium'), p('50', 'Vendor', 'Ingenium-mix')],
      ),
    ).toEqual([
      { id: 2, qboId: '7', qboType: 'Customer', linkedAs: 'Ingenium' },
    ]);
  });

  it('leaves a correct link alone', () => {
    expect(
      relinkPlan([t(3, 'Hydro', '4', 'Vendor')], [p('4', 'Vendor', 'Hydro')]),
    ).toEqual([]);
  });

  it('never links through a "-mix" payee, and never links a "-mix" name', () => {
    expect(
      relinkPlan(
        [t(4, 'Walmart'), t(5, 'Walmart-mix')],
        [p('8', 'Vendor', 'Walmart-mix')],
      ),
    ).toEqual([]);
  });

  it('leaves a name with no exact match untouched, link and all', () => {
    expect(
      relinkPlan(
        [t(6, 'Walmart - Office', '11', 'Vendor')],
        [p('12', 'Vendor', 'WALMART #123')],
      ),
    ).toEqual([]);
  });

  it('matches through QuickBooks spelling rules (colons, double spaces)', () => {
    expect(
      relinkPlan([t(7, 'A:B  Co')], [p('3', 'Employee', 'A B Co')]),
    ).toEqual([{ id: 7, qboId: '3', qboType: 'Employee', linkedAs: 'A B Co' }]);
  });

  it('matches neither of two payees spelled the same', () => {
    expect(
      relinkPlan(
        [t(8, 'Same')],
        [p('1', 'Vendor', 'Same'), p('2', 'Customer', 'same')],
      ),
    ).toEqual([]);
  });
});

describe('relinkPlan — sub-customers (step8 2026-12-03)', () => {
  it('finds a sub-customer by its "Parent:Child" name', () => {
    expect(
      relinkPlan(
        [t(7, '2 - CAD:9528-8924 QC inc. Ultimate leasing')],
        [
          {
            ...p('88', 'Customer', '9528-8924 QC inc. Ultimate leasing'),
            fullName: '2 - CAD:9528-8924 QC inc. Ultimate leasing',
          },
        ],
      ),
    ).toEqual([
      {
        id: 7,
        qboId: '88',
        qboType: 'Customer',
        linkedAs: '9528-8924 QC inc. Ultimate leasing',
      },
    ]);
  });

  it('a DisplayName of that spelling wins over a full name', () => {
    expect(
      relinkPlan(
        [t(8, 'A:B')],
        [
          { ...p('1', 'Customer', 'B'), fullName: 'A:B' },
          p('2', 'Vendor', 'A:B'),
        ],
      ),
    ).toEqual([{ id: 8, qboId: '2', qboType: 'Vendor', linkedAs: 'A:B' }]);
  });
});

describe('refLinkPlan (step8 2026-12-03)', () => {
  const payees = [
    p('640', 'Customer', 'Acme'),
    p('641', 'Vendor', 'Acme Supply'),
    p('700', 'Vendor', 'Walmart-mix'),
  ];
  const unlinked = new Set(['n:acme inc', 's:12', 'n:two', 'n:mixed', 'n:gone']);

  it('links an owner whose rows all carry one live payee', () => {
    const plan = refLinkPlan(
      [
        { owner: 'n:acme inc', payeeId: '640', mix: false },
        { owner: 'n:acme inc', payeeId: null, mix: false },
        { owner: 's:12', payeeId: '641', mix: false },
      ],
      payees,
      unlinked,
    );
    expect([...plan].map(([o, q]) => [o, q.id])).toEqual([
      ['n:acme inc', '640'],
      ['s:12', '641'],
    ]);
  });

  it('two payees, a -mix payee, a gone payee or an already linked owner = nothing', () => {
    const plan = refLinkPlan(
      [
        { owner: 'n:two', payeeId: '640', mix: false },
        { owner: 'n:two', payeeId: '641', mix: false },
        { owner: 'n:mixed', payeeId: '700', mix: true },
        { owner: 'n:gone', payeeId: '999', mix: false },
        { owner: 'n:linked', payeeId: '640', mix: false },
      ],
      payees,
      unlinked,
    );
    expect(plan.size).toBe(0);
  });
});

describe('wrapperQboType (step8 2026-12-03)', () => {
  it('takes the type every linked sub-name shares', () => {
    expect(wrapperQboType(['Customer', null, 'Customer'])).toBe('Customer');
  });
  it('mixed types or no link = none', () => {
    expect(wrapperQboType(['Customer', 'Vendor'])).toBeNull();
    expect(wrapperQboType([null, null])).toBeNull();
  });
});
