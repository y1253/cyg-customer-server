import {
  filterProducts,
  orphanItemRules,
  orphanNameRuleIds,
} from './staff-rules-pages.util';
import type { ProductView } from './product-memory.util';

const product = (
  itemKey: string,
  name: string,
  category: string,
): ProductView => ({
  itemKey,
  name,
  category,
  source: 'parent',
  suggested: null,
  rows: 1,
  total: 1,
});

describe('staff-rules-pages.util', () => {
  const products = [
    product('pampers', 'Pampers', 'Supplies'),
    product('milk', 'Milk 2%', 'Meals & Entertainment'),
  ];

  it('searches receipt items by name or category', () => {
    expect(filterProducts(products, ' PAMP ').map((p) => p.itemKey)).toEqual([
      'pampers',
    ]);
    expect(filterProducts(products, 'meals').map((p) => p.itemKey)).toEqual([
      'milk',
    ]);
    expect(filterProducts(products, '')).toHaveLength(2);
  });

  it('lists item rules with no receipt lines, never a merge', () => {
    const rules = [
      { itemKey: 'pampers', name: null },
      { itemKey: 'soap', name: null },
      { itemKey: 'old milk', name: 'Milk 2%' },
    ];
    expect(orphanItemRules(rules, products, '')).toEqual([
      { itemKey: 'soap', name: null },
    ]);
    expect(orphanItemRules(rules, products, 'xyz')).toEqual([]);
  });

  it('finds NAME rules for names the book does not have', () => {
    const rules = [
      { id: 1, matchKey: 'walmart', name: null },
      { id: 2, matchKey: 'wal-mart', name: 'Walmart' },
      { id: 3, matchKey: 'costco', name: null },
    ];
    expect(orphanNameRuleIds(rules, [{ name: 'Walmart' }])).toEqual([3]);
  });
});
