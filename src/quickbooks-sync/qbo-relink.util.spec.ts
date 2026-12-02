import { relinkPlan, type QboPayee, type RelinkTarget } from './qbo-relink.util';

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
