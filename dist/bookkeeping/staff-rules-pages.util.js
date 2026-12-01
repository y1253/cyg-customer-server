"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.filterProducts = filterProducts;
exports.orphanItemRules = orphanItemRules;
exports.orphanNameRuleIds = orphanNameRuleIds;
const lower = (s) => (s ?? '').toLowerCase();
function filterProducts(products, rawQ) {
    const q = rawQ.trim().toLowerCase();
    if (!q)
        return [...products];
    return products.filter((p) => lower(p.name).includes(q) || lower(p.category).includes(q));
}
function orphanItemRules(rules, products, rawQ) {
    const q = rawQ.trim().toLowerCase();
    const known = new Set(products.map((p) => p.itemKey));
    return rules.filter((r) => !r.name && !known.has(r.itemKey) && (!q || r.itemKey.includes(q)));
}
function orphanNameRuleIds(rules, names) {
    const shown = new Set(names.map((n) => lower(n.name)));
    return rules
        .filter((r) => !shown.has(lower(r.matchKey)) && !(r.name && shown.has(lower(r.name))))
        .map((r) => r.id);
}
//# sourceMappingURL=staff-rules-pages.util.js.map