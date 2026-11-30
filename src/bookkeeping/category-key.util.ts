import { CHART_OF_ACCOUNTS } from './chart-of-accounts';

/**
 * step11 part 6 (2026-11-29): two category names that mean the same account —
 * "Office Expense" and "Office expenses", "Meals & Entertainment" and "Meal and
 * entertainment", "Parent:Child" and "Parent Child". Lower case, "&" read as "and", every
 * character that is not a letter or digit dropped, and a plural ending taken off each word
 * longer than 3 letters ("ies" → "y", a final "s" but never "ss").
 */
export function categoryKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => {
      if (w.length <= 3) return w;
      if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
      if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
      return w;
    })
    .join('');
}

/**
 * The built-in chart account spelled differently from `name` but meaning the same one
 * ("Office expenses" → "Office Expense"); null when `name` is a chart account or has no twin.
 */
export function chartTwinOf(name: string): string | null {
  const key = categoryKey(name);
  if (!key) return null;
  const twin = CHART_OF_ACCOUNTS.find(
    (a) => a.name !== name && categoryKey(a.name) === key,
  );
  return twin?.name ?? null;
}
