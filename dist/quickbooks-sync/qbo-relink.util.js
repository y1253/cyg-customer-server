"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.relinkKey = void 0;
exports.relinkPlan = relinkPlan;
exports.refLinkPlan = refLinkPlan;
exports.wrapperQboType = wrapperQboType;
const qbo_mapping_util_1 = require("./qbo-mapping.util");
const relinkKey = (name) => (0, qbo_mapping_util_1.qboText)(name).toLowerCase();
exports.relinkKey = relinkKey;
const isMix = (name) => /-mix\s*$/i.test(name);
function relinkPlan(targets, payees) {
    const byKey = new Map();
    for (const p of payees) {
        if (!p.id || !p.name || isMix(p.name))
            continue;
        const key = (0, exports.relinkKey)(p.name);
        if (!key)
            continue;
        byKey.set(key, byKey.has(key) ? null : p);
    }
    for (const p of payees) {
        if (!p.id || !p.fullName || isMix(p.name))
            continue;
        const key = (0, exports.relinkKey)(p.fullName);
        if (key && key !== (0, exports.relinkKey)(p.name) && !byKey.has(key))
            byKey.set(key, p);
    }
    const out = [];
    for (const t of targets) {
        const key = (0, exports.relinkKey)(t.name);
        if (!key || isMix(t.name))
            continue;
        const p = byKey.get(key);
        if (!p)
            continue;
        if (t.qboId === p.id && t.qboType === p.type)
            continue;
        out.push({ id: t.id, qboId: p.id, qboType: p.type, linkedAs: p.name });
    }
    return out;
}
function refLinkPlan(rows, payees, unlinked) {
    const live = new Map(payees.filter((p) => p.id && !isMix(p.name)).map((p) => [p.id, p]));
    const seen = new Map();
    for (const r of rows) {
        if (!unlinked.has(r.owner) || !r.payeeId)
            continue;
        if (seen.get(r.owner) === null)
            continue;
        if (r.mix) {
            seen.set(r.owner, null);
            continue;
        }
        const ids = seen.get(r.owner) ?? new Set();
        ids.add(r.payeeId);
        seen.set(r.owner, ids);
    }
    const out = new Map();
    for (const [owner, ids] of seen) {
        if (!ids || ids.size !== 1)
            continue;
        const payee = live.get([...ids][0]);
        if (payee)
            out.set(owner, payee);
    }
    return out;
}
function wrapperQboType(subTypes) {
    const types = new Set(subTypes.filter((t) => !!t));
    if (types.size !== 1)
        return null;
    const [type] = [...types];
    return type === 'Vendor' || type === 'Customer' || type === 'Employee'
        ? type
        : null;
}
//# sourceMappingURL=qbo-relink.util.js.map