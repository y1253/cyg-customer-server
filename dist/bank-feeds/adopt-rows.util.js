"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADOPT_DAYS = void 0;
exports.adoptMatches = adoptMatches;
exports.ADOPT_DAYS = 3;
const DAY_MS = 86_400_000;
const time = (d) => Date.parse(`${d}T00:00:00Z`);
const text = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();
function adoptMatches(rows, txns) {
    const out = [];
    const usedRows = new Set();
    const usedTxns = new Set();
    const near = (r, t) => r.cents === t.cents &&
        Math.abs(time(r.date) - time(t.date)) <= exports.ADOPT_DAYS * DAY_MS;
    const take = (row, txn) => {
        usedRows.add(row.id);
        usedTxns.add(txn.id);
        out.push({ row, txn });
    };
    const pairs = rows
        .flatMap((r) => txns
        .filter((t) => near(r, t) && text(r.description) === text(t.description))
        .map((t) => ({ r, t, gap: Math.abs(time(r.date) - time(t.date)) })))
        .sort((a, b) => a.gap - b.gap || a.r.id - b.r.id || (a.t.id < b.t.id ? -1 : 1));
    for (const { r, t } of pairs)
        if (!usedRows.has(r.id) && !usedTxns.has(t.id))
            take(r, t);
    const restRows = rows.filter((r) => !usedRows.has(r.id));
    const restTxns = txns.filter((t) => !usedTxns.has(t.id));
    for (const r of restRows) {
        const mine = restTxns.filter((t) => near(r, t));
        if (mine.length !== 1)
            continue;
        if (restRows.filter((x) => near(x, mine[0])).length === 1)
            take(r, mine[0]);
    }
    return out;
}
//# sourceMappingURL=adopt-rows.util.js.map