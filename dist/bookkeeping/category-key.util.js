"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.categoryKey = categoryKey;
exports.chartTwinOf = chartTwinOf;
const chart_of_accounts_1 = require("./chart-of-accounts");
function categoryKey(name) {
    return name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/&/g, ' and ')
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
        .map((w) => {
        if (w.length <= 3)
            return w;
        if (w.endsWith('ies'))
            return `${w.slice(0, -3)}y`;
        if (w.endsWith('s') && !w.endsWith('ss'))
            return w.slice(0, -1);
        return w;
    })
        .join('');
}
function chartTwinOf(name) {
    const key = categoryKey(name);
    if (!key)
        return null;
    const twin = chart_of_accounts_1.CHART_OF_ACCOUNTS.find((a) => a.name !== name && categoryKey(a.name) === key);
    return twin?.name ?? null;
}
//# sourceMappingURL=category-key.util.js.map