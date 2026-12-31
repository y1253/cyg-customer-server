"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DATE_TOLERANCE_DAYS = void 0;
exports.findDuplicateRows = findDuplicateRows;
exports.matchWindow = matchWindow;
exports.storedDuplicates = storedDuplicates;
const name_memory_util_1 = require("./name-memory.util");
exports.DATE_TOLERANCE_DAYS = 2;
const DAY_MS = 86_400_000;
const dayNumber = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
function findDuplicateRows(rows, existing, kept = []) {
    const newRows = rows.map((r) => ({
        ...r,
        key: (0, name_memory_util_1.descriptionKey)(r.description),
    }));
    const pool = existing
        .filter((e) => e.day !== null)
        .map((e) => ({ ...e, key: (0, name_memory_util_1.descriptionKey)(e.description), used: false }));
    const forced = new Set();
    for (const k of kept) {
        const key = (0, name_memory_util_1.descriptionKey)(k.description);
        const hit = newRows.find((r) => !forced.has(r.index) &&
            r.day === k.day &&
            r.cents === k.cents &&
            r.key === key) ??
            newRows.find((r) => !forced.has(r.index) && r.day === k.day && r.cents === k.cents);
        if (hit)
            forced.add(hit.index);
    }
    const out = new Map();
    const take = (r, e) => {
        e.used = true;
        out.set(r.index, {
            index: r.index,
            matchedTransactionId: e.id,
            matchedStatementId: e.statementId,
        });
    };
    const candidates = newRows.filter((r) => r.day !== null && !forced.has(r.index));
    for (const sameKey of [true, false]) {
        for (const r of candidates) {
            if (out.has(r.index))
                continue;
            const e = pool.find((p) => !p.used &&
                p.day === r.day &&
                p.cents === r.cents &&
                (!sameKey || p.key === r.key));
            if (e)
                take(r, e);
        }
    }
    for (const r of candidates) {
        if (out.has(r.index) || !r.key)
            continue;
        const d = dayNumber(r.day);
        let best;
        let bestGap = Infinity;
        for (const p of pool) {
            if (p.used || p.cents !== r.cents || p.key !== r.key)
                continue;
            const gap = Math.abs(dayNumber(p.day) - d);
            if (gap <= exports.DATE_TOLERANCE_DAYS && gap < bestGap) {
                best = p;
                bestGap = gap;
            }
        }
        if (best)
            take(r, best);
    }
    return [...out.values()].sort((a, b) => a.index - b.index);
}
function matchWindow(rows) {
    const days = rows
        .map((r) => r.day)
        .filter((d) => d !== null)
        .sort();
    if (!days.length)
        return null;
    const from = new Date(Date.parse(`${days[0]}T00:00:00Z`) - exports.DATE_TOLERANCE_DAYS * DAY_MS);
    const to = new Date(Date.parse(`${days[days.length - 1]}T00:00:00Z`) +
        exports.DATE_TOLERANCE_DAYS * DAY_MS);
    return { from, to };
}
function storedDuplicates(json) {
    if (!Array.isArray(json))
        return [];
    return json.filter((d) => !!d &&
        typeof d === 'object' &&
        typeof d.index === 'number' &&
        !!d.row &&
        typeof d.row === 'object');
}
//# sourceMappingURL=duplicate-rows.util.js.map