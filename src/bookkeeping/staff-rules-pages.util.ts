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
