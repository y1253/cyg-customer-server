"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.payeeFilterOf = void 0;
exports.buildPayeeRows = buildPayeeRows;
exports.rowOf = rowOf;
exports.payeeMatches = payeeMatches;
exports.payeeCounts = payeeCounts;
exports.parsePayeeFilter = parsePayeeFilter;
const names_query_util_1 = require("./names-query.util");
const lower = (s) => (s ?? '').toLowerCase();
const isMix = (name) => /-mix\s*$/i.test(name);
function buildPayeeRows(input) {
    const live = new Set(input.payees.map((p) => p.id));
    const linked = new Map();
    const parents = new Map();
    const add = (qboId, entry) => {
        if (qboId && live.has(qboId))
            linked.set(qboId, [...(linked.get(qboId) ?? []), entry]);
    };
    const wrappers = new Set(input.subs
        .filter((s) => !input.subLinks.get(s.id)?.splitKey)
        .map((s) => lower(s.parent)));
    for (const sub of input.subs) {
        const link = input.subLinks.get(sub.id);
        if (link?.splitKey)
            continue;
        const { parent, ...flat } = sub;
        add(link?.qboId, { kind: 'sub', sub: flat });
        if (link?.qboId)
            parents.set(link.qboId, (parents.get(link.qboId) ?? new Set()).add(parent));
    }
    for (const name of input.names) {
        if (name.unclarified)
            continue;
        if (wrappers.has(lower(name.name))) {
            const id = input.nameLinks.get(name.name.trim().toLowerCase())?.qboId;
            if (id && !linked.has(id))
                parents.set(id, new Set([name.name]));
            continue;
        }
        add(input.nameLinks.get(name.name.trim().toLowerCase())?.qboId, {
            kind: 'name',
            name,
        });
    }
    return input.payees
        .map((p) => {
        const row = rowOf(p, linked.get(p.id) ?? []);
        const names = parents.get(p.id);
        const whole = names?.size === 1 &&
            row.entries.length !== 1 &&
            row.entries.every((e) => e.kind === 'sub');
        return whole ? { ...row, wrapper: [...names][0] } : row;
    })
        .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, {
        sensitivity: 'base',
        numeric: true,
    }));
}
function rowOf(p, entries) {
    const categories = [
        ...new Set(entries.map((e) => (e.kind === 'sub' ? e.sub.category : e.name.category))),
    ];
    let rows = 0;
    let cents = 0;
    for (const e of entries) {
        const v = e.kind === 'sub' ? e.sub : e.name;
        rows += v.rows;
        cents += Math.round(v.total * 100);
    }
    return {
        key: `q:${p.id}`,
        displayName: p.name,
        type: p.type,
        qboId: p.id,
        empty: entries.length === 0,
        mix: isMix(p.name),
        entries,
        categories,
        rows,
        total: cents / 100,
    };
}
function payeeMatches(row, view, query) {
    const q = query.q;
    if (!q)
        return true;
    if (lower(row.displayName).includes(q))
        return true;
    return row.entries.some((e) => e.kind === 'name'
        ? (0, names_query_util_1.nameMatches)(e.name, [], view, query)
        : lower(e.sub.name).includes(q) ||
            lower(e.sub.category).includes(q) ||
            (view.subDescriptions[e.sub.id] ?? []).some((d) => lower(d.description).includes(q)));
}
const payeeFilterOf = (row) => row.type;
exports.payeeFilterOf = payeeFilterOf;
function payeeCounts(rows) {
    const counts = {
        ALL: rows.length,
        Customer: 0,
        Vendor: 0,
        Employee: 0,
    };
    for (const r of rows)
        counts[(0, exports.payeeFilterOf)(r)]++;
    return counts;
}
function parsePayeeFilter(raw) {
    return raw === 'Customer' || raw === 'Vendor' || raw === 'Employee'
        ? raw
        : 'ALL';
}
//# sourceMappingURL=payees.util.js.map