import {
  parseQboRefs,
  rekeyAccounts,
  rekeyPayee,
  reusableAccount,
  reusablePayee,
} from './qbo-refs.util';

/** step11 part 7 (2026-11-30): a pushed row keeps its QuickBooks payee and accounts. */
describe('qboRefs', () => {
  const stored = parseQboRefs({
    payee: {
      name: 'abc office equipment',
      subNameId: 336,
      mix: false,
      id: '200000513',
      type: 'Vendor',
    },
    accounts: { 'Office Expense': '67' },
  });

  it('reads only what is well formed', () => {
    expect(parseQboRefs(null)).toEqual({ payee: null, accounts: {} });
    expect(parseQboRefs([1])).toEqual({ payee: null, accounts: {} });
    expect(
      parseQboRefs({ payee: { id: '1', type: 'Bank' }, accounts: { A: 3 } }),
    ).toEqual({ payee: null, accounts: {} });
    expect(stored.payee?.id).toBe('200000513');
  });

  it('reuses the payee while the row is the same name / sub-name / mix', () => {
    const key = { name: 'ABC office equipment', subNameId: 336, mix: false };
    expect(reusablePayee(stored, key)).toEqual({
      id: '200000513',
      type: 'Vendor',
    });
    // another sub-name, another name, or now divided = resolved anew
    expect(reusablePayee(stored, { ...key, subNameId: 335 })).toBeNull();
    expect(reusablePayee(stored, { ...key, name: 'Staples' })).toBeNull();
    expect(reusablePayee(stored, { ...key, mix: true })).toBeNull();
  });

  it('reuses an account only for the same category, while QuickBooks still has it', () => {
    const live = new Set(['67', '43']);
    expect(reusableAccount(stored, 'Office Expense', live)).toBe('67');
    expect(reusableAccount(stored, 'Office expenses', live)).toBeNull();
    expect(
      reusableAccount(stored, 'Office Expense', new Set(['43'])),
    ).toBeNull();
  });

  it('a category merge moves the key, so the account stays', () => {
    const merged = rekeyAccounts(stored, 'office expense', 'Office expenses');
    expect(merged?.accounts).toEqual({ 'Office expenses': '67' });
    expect(reusableAccount(merged!, 'Office expenses', new Set(['67']))).toBe(
      '67',
    );
    // nothing of it, or the same name → nothing to write
    expect(rekeyAccounts(stored, 'Rent', 'Office expenses')).toBeNull();
    expect(
      rekeyAccounts(stored, 'Office Expense', 'Office Expense'),
    ).toBeNull();
    // the target already has its own account → it wins
    const both = parseQboRefs({ accounts: { A: '1', B: '2' } });
    expect(rekeyAccounts(both, 'A', 'B')?.accounts).toEqual({ B: '2' });
  });

  it('a name merge moves the payee key, so the vendor stays', () => {
    const moved = rekeyPayee(stored, {
      name: 'abc office equipment',
      subNameId: 335,
    });
    expect(moved?.payee).toMatchObject({ subNameId: 335, id: '200000513' });
    expect(
      reusablePayee(moved!, {
        name: 'abc office equipment',
        subNameId: 335,
        mix: false,
      })?.id,
    ).toBe('200000513');
    expect(
      rekeyPayee(stored, { name: 'abc office equipment', subNameId: 336 }),
    ).toBeNull();
    expect(
      rekeyPayee(parseQboRefs({}), { name: 'x', subNameId: null }),
    ).toBeNull();
  });

  it('step11 part 8: keeps the QuickBooks bank of a row brought in from it, and the lock', () => {
    const refs = parseQboRefs({
      accounts: {},
      bank: { id: '12', kind: 'CREDIT_CARD' },
      locked: true,
    });
    expect(refs.bank).toEqual({ id: '12', kind: 'CREDIT_CARD' });
    expect(refs.locked).toBe(true);
    expect(parseQboRefs({ bank: { kind: 'BANK' } }).bank).toBeUndefined();
    // a merge re-key keeps them
    expect(
      rekeyPayee(
        parseQboRefs({
          payee: { name: 'a', subNameId: 1, id: '5', type: 'Vendor' },
          bank: { id: '12', kind: 'BANK' },
        }),
        { name: 'a', subNameId: 2 },
      )?.bank,
    ).toEqual({ id: '12', kind: 'BANK' });
  });
});
