import type { QboPayee } from '../quickbooks-sync/qbo-relink.util';
import type { SubNameView } from './sub-names.service';
import type { NameView } from './tax.service';
import {
  buildPayeeRows,
  payeeCounts,
  payeeMatches,
  type StoredLink,
} from './payees.util';

const name = (n: string, category = 'Sales', rows = 1, total = 10): NameView =>
  ({ name: n, category, rows, total, descriptions: [] }) as unknown as NameView;
const sub = (
  id: number,
  parent: string,
  n: string,
  category: string,
  rows = 1,
  total = 5,
): SubNameView =>
  ({ id, parent, name: n, category, rows, total }) as unknown as SubNameView;
const payee = (id: string, type: QboPayee['type'], n: string): QboPayee => ({
  id,
  type,
  name: n,
});

const build = (
  payees: QboPayee[],
  names: NameView[],
  subs: SubNameView[],
  nameLinks: Record<string, StoredLink> = {},
  subLinks: Record<number, StoredLink> = {},
) =>
  buildPayeeRows({
    payees,
    names,
    subs,
    nameLinks: new Map(Object.entries(nameLinks)),
    subLinks: new Map(Object.entries(subLinks).map(([k, v]) => [Number(k), v])),
  });

describe('buildPayeeRows (step8 2026-12-03)', () => {
  it('lists QuickBooks payees by DisplayName with the linked entries, A–Z', () => {
    const rows = build(
      [payee('9', 'Vendor', 'Walmart Office'), payee('7', 'Customer', 'Acme')],
      [name('Acme Inc')],
      [],
      { 'acme inc': { qboId: '7' } },
    );
    expect(rows.map((r) => [r.displayName, r.type, r.entries.length])).toEqual([
      ['Acme', 'Customer', 1],
      ['Walmart Office', 'Vendor', 0],
    ]);
  });

  it('only QuickBooks payees are rows; a sub-name comes without its parent', () => {
    const rows = build(
      [payee('11', 'Vendor', 'Walmart - Office')],
      [name('Walmart'), name('Hydro')],
      [
        sub(1, 'Walmart', 'Walmart - Office', 'Office'),
        sub(2, 'Walmart', 'Walmart - Repairs', 'Repairs'),
      ],
      {},
      { 1: { qboId: '11', splitKey: '' }, 2: { qboId: null, splitKey: '' } },
    );
    expect(rows.map((r) => [r.key, r.displayName, r.type, r.empty])).toEqual([
      ['q:11', 'Walmart - Office', 'Vendor', false],
    ]);
    expect(rows[0].entries[0]).toEqual({
      kind: 'sub',
      sub: {
        id: 1,
        name: 'Walmart - Office',
        category: 'Office',
        rows: 1,
        total: 5,
      },
    });
  });

  it('a payee of several categories carries the whole name (requests #49 / #50)', () => {
    const subs = [
      sub(1, 'BP Pharmacy', 'BP Pharmacy - Office', 'Office'),
      sub(2, 'BP Pharmacy', 'BP Pharmacy - Loan', 'Loan'),
      sub(3, 'Other', 'Other - Loan', 'Loan'),
    ];
    const payees = [payee('64', 'Vendor', 'BP Pharmacy')];
    const link = (qboId: string | null) => ({ qboId, splitKey: '' });
    const all = [name('BP Pharmacy'), name('Other')];
    const wrapperOf = (links: Record<number, StoredLink>) =>
      build(payees, all, subs, { 'bp pharmacy': { qboId: '64' } }, links)[0]
        .wrapper;
    expect(wrapperOf({ 1: link('64'), 2: link('64') })).toBe('BP Pharmacy');
    // One entry is that sub-name itself; two different names are not one name.
    expect(wrapperOf({ 1: link('64') })).toBeUndefined();
    expect(wrapperOf({ 1: link('64'), 3: link('64') })).toBeUndefined();
    // Separated: nothing is linked to it but the name.
    expect(wrapperOf({ 1: link('70'), 2: link('71') })).toBe('BP Pharmacy');
  });

  it('a payee with nothing linked is empty; a dead link or a split sub-name is no row', () => {
    const rows = build(
      [payee('20', 'Customer', 'New client')],
      [name('Bell'), name('Hydro')],
      [sub(3, 'Hydro', 'Hydro - Utilities - GST', 'Utilities')],
      { bell: { qboId: '99' } },
      { 3: { qboId: '20', splitKey: 'g4' } },
    );
    expect(rows).toMatchObject([
      { key: 'q:20', empty: true, rows: 0, entries: [] },
    ]);
  });

  it('several entries on one payee add up; a -mix payee is flagged', () => {
    const rows = build(
      [payee('5', 'Vendor', 'Agence'), payee('6', 'Vendor', 'Agence-mix')],
      [name('Agence')],
      [
        sub(1, 'Agence', 'Agence - Travel', 'Travel', 2, 10.1),
        sub(2, 'Agence', 'Agence - Auto', 'Auto', 3, 0.2),
      ],
      {},
      { 1: { qboId: '5' }, 2: { qboId: '5' } },
    );
    expect(rows[0]).toMatchObject({
      displayName: 'Agence',
      rows: 5,
      total: 10.3,
      categories: ['Travel', 'Auto'],
    });
    expect(rows[1]).toMatchObject({ displayName: 'Agence-mix', mix: true });
  });

  it('searches the QuickBooks name and the entries; counts per type', () => {
    const rows = build(
      [payee('7', 'Customer', 'Acme'), payee('8', 'Vendor', 'Bell')],
      [name('Acme Inc', 'Consulting income')],
      [],
      { 'acme inc': { qboId: '7' } },
    );
    const view = { subDescriptions: {} };
    const hit = (q: string) =>
      rows
        .filter((r) => payeeMatches(r, view, { q, hits: new Map() }))
        .map((r) => r.displayName);
    expect(hit('bel')).toEqual(['Bell']);
    expect(hit('consulting')).toEqual(['Acme']);
    expect(payeeCounts(rows)).toEqual({
      ALL: 2,
      Customer: 1,
      Vendor: 1,
      Employee: 0,
    });
  });
});
