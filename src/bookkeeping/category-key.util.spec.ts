import { categoryKey, chartTwinOf } from './category-key.util';

describe('categoryKey', () => {
  it('reads plural, case and punctuation as the same account', () => {
    expect(categoryKey('Office Expense')).toBe(categoryKey('Office expenses'));
    expect(categoryKey('office-expense')).toBe(categoryKey('Office Expense'));
    expect(categoryKey('Meals & Entertainment')).toBe(
      categoryKey('Meal and entertainment'),
    );
    expect(categoryKey('Parent:Child')).toBe(categoryKey('Parent Child'));
    expect(categoryKey('Utilities')).toBe(categoryKey('Utility'));
  });

  it('keeps different accounts apart', () => {
    expect(categoryKey('Office Expense')).not.toBe(
      categoryKey('Office Supplies'),
    );
    expect(categoryKey('Gas')).not.toBe(categoryKey('Ga'));
    expect(categoryKey('Business')).toBe('business');
  });
});

describe('chartTwinOf', () => {
  it('finds the built-in account spelled another way', () => {
    expect(chartTwinOf('Office expenses')).toBe('Office Expense');
    expect(chartTwinOf('Bank fee')).toBe('Bank Fees');
  });

  it('is null for a chart account or a name with no twin', () => {
    expect(chartTwinOf('Office Expense')).toBeNull();
    expect(chartTwinOf('Pet food')).toBeNull();
  });
});
