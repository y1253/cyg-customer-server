import { relinkKey, type QboPayee } from '../quickbooks-sync/qbo-relink.util';
import type { ProductView } from './product-memory.util';

/**
 * 2026-12-01 (user: "search bar and infinite scrolling server side under names and receipt
 * items"): the internal Rules tab's lists are searched and paged here (PURE).
 */

const lower = (s: string | null | undefined) => (s ?? '').toLowerCase();

/** The receipt items the search keeps (name or category), in the Products order. */
export function filterProducts(
  products: readonly ProductView[],
  rawQ: string,
): ProductView[] {
  const q = rawQ.trim().toLowerCase();
  if (!q) return [...products];
  return products.filter(
    (p) => lower(p.name).includes(q) || lower(p.category).includes(q),
  );
}

/** Item rules for items with no receipt lines that are not merges either. */
export function orphanItemRules<
  T extends { itemKey: string; name: string | null },
>(rules: readonly T[], products: readonly ProductView[], rawQ: string): T[] {
  const q = rawQ.trim().toLowerCase();
  const known = new Set(products.map((p) => p.itemKey));
  return rules.filter(
    (r) => !r.name && !known.has(r.itemKey) && (!q || r.itemKey.includes(q)),
  );
}

/** NAME rules whose payee and target name are no name of the book (no rows yet). */
export function orphanNameRuleIds(
  rules: ReadonlyArray<{ id: number; matchKey: string; name: string | null }>,
  names: ReadonlyArray<{ name: string }>,
): number[] {
  const shown = new Set(names.map((n) => lower(n.name)));
  return rules
    .filter(
      (r) =>
        !shown.has(lower(r.matchKey)) && !(r.name && shown.has(lower(r.name))),
    )
    .map((r) => r.id);
}

/**
 * step8 (2026-12-22, request #45): the NAME rules whose payee (or the name it is renamed to)
 * QuickBooks has — by its DisplayName or, for a sub-customer, its "Parent:Child" full name.
 * A "-mix" payee is ours (one transaction in several categories), so it never counts.
 */
export function rulesInQuickBooks<
  T extends { matchKey: string; name: string | null },
>(rules: readonly T[], payees: readonly QboPayee[]): T[] {
  const known = new Set<string>();
  for (const p of payees) {
    if (/-mix\s*$/i.test(p.name)) continue;
    known.add(relinkKey(p.name));
    if (p.fullName) known.add(relinkKey(p.fullName));
  }
  known.delete('');
  return rules.filter(
    (r) =>
      known.has(relinkKey(r.matchKey)) ||
      (!!r.name && known.has(relinkKey(r.name))),
  );
}
