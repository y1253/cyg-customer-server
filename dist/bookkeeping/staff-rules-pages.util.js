"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.filterProducts = filterProducts;
exports.orphanItemRules = orphanItemRules;
exports.orphanNameRuleIds = orphanNameRuleIds;
exports.rulesInQuickBooks = rulesInQuickBooks;
const qbo_relink_util_1 = require("../quickbooks-sync/qbo-relink.util");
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
function rulesInQuickBooks(rules, payees) {
    const known = new Set();
    for (const p of payees) {
        if (/-mix\s*$/i.test(p.name))
            continue;
        known.add((0, qbo_relink_util_1.relinkKey)(p.name));
        if (p.fullName)
            known.add((0, qbo_relink_util_1.relinkKey)(p.fullName));
    }
    known.delete('');
    return rules.filter((r) => known.has((0, qbo_relink_util_1.relinkKey)(r.matchKey)) ||
        (!!r.name && known.has((0, qbo_relink_util_1.relinkKey)(r.name))));
}
//# sourceMappingURL=staff-rules-pages.util.js.map