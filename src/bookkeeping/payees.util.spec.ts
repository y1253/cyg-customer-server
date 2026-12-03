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

  it('never shows a parent with sub-names — each sub-name stands alone, flat', () => {
    const rows = build(
      [payee('11', 'Vendor', 'Walmart - Office')],
      [name('Walmart')],
      [
        sub(1, 'Walmart', 'Walmart - Office', 'Office'),
        sub(2, 'Walmart', 'Walmart - Repairs', 'Repairs'),
      ],
      {},
      { 1: { qboId: '11', splitKey: '' }, 2: { qboId: null, splitKey: '' } },
    );
    expect(rows.map((r) => [r.key, r.displayName, r.type])).toEqual([
      ['q:11', 'Walmart - Office', 'Vendor'],
      ['s:2', 'Walmart - Repairs', null],
    ]);
  });

  it('leaves out a one-time split sub-name and Unclarified name', () => {
    const unclarified = { ...name('Unclarified name'), unclarified: true };
    const rows = build(
      [],
      [unclarified as NameView, name('Hydro')],
      [sub(3, 'Hydro', 'Hydro - Utilities - GST', 'Utilities')],
      {},
      { 3: { qboId: null, splitKey: 'g4' } },
    );
    expect(rows.map((r) => r.key)).toEqual(['n:Hydro']);
  });

  it('a link to a payee QuickBooks no longer has = not in QuickBooks yet', () => {
    const rows = build([], [name('Bell')], [], { bell: { qboId: '99' } });
    expect(rows).toMatchObject([{ key: 'n:Bell', type: null, qboId: null }]);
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
      NONE: 0,
    });
  });
});
