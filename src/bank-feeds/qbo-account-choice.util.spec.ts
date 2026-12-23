import { changedChoices, qboChoiceProblem } from './qbo-account-choice.util';

/** Request #46 (2026-12-22): staff pick the QuickBooks account a bank posts to. */
describe('qbo-account-choice.util', () => {
  const own = [
    { id: 1, name: 'Visa', kind: 'CREDIT_CARD', qboAccountId: '66' },
    { id: 2, name: 'Chequing', kind: 'BANK', qboAccountId: null },
    { id: 3, name: 'Savings', kind: 'BANK', qboAccountId: null },
  ];
  const live = [
    { id: '66', name: 'TD Visa', acctNum: null, type: 'Credit Card' },
    { id: '35', name: 'TD Chequing', acctNum: null, type: 'Bank' },
    { id: '36', name: 'BMO', acctNum: null, type: 'Bank' },
  ];
  const problem = (
    choices: Parameters<typeof qboChoiceProblem>[1],
    used = new Map<string, string>(),
  ) => qboChoiceProblem(own, choices, live, used);

  it('sees only what changes (absent = as it is, null = automatic)', () => {
    expect(
      changedChoices(own, [
        { id: 1, qboAccountId: '66' },
        { id: 2 },
        { id: 3, qboAccountId: null },
      ]),
    ).toEqual([]);
    expect(changedChoices(own, [{ id: 1, qboAccountId: null }])).toHaveLength(
      1,
    );
  });

  it('takes a live account of the right type', () => {
    expect(problem([{ id: 2, qboAccountId: '35' }])).toBeNull();
    expect(
      problem([{ id: 2, qboCreate: { name: 'New one', type: 'Bank' } }]),
    ).toBeNull();
  });

  it('refuses the wrong type, a gone account, one in use or picked twice', () => {
    expect(problem([{ id: 1, qboAccountId: '35' }])).toMatch(/Credit Card/);
    expect(
      problem([{ id: 1, qboCreate: { name: 'X', type: 'Bank' } }]),
    ).toMatch(/must be a Credit Card/);
    expect(problem([{ id: 2, qboAccountId: '99' }])).toMatch(/no longer/);
    expect(
      problem([{ id: 2, qboAccountId: '36' }], new Map([['36', 'BMO ••1']])),
    ).toMatch(/already used by BMO/);
    expect(
      problem([
        { id: 2, qboAccountId: '35' },
        { id: 3, qboAccountId: '35' },
      ]),
    ).toMatch(/two bank accounts/);
  });

  it('refuses to make an account QuickBooks already has', () => {
    expect(
      problem([{ id: 2, qboCreate: { name: ' td chequing', type: 'Bank' } }]),
    ).toMatch(/choose it from the list/);
  });
});
