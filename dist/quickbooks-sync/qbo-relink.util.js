"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.relinkKey = void 0;
exports.relinkPlan = relinkPlan;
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
//# sourceMappingURL=qbo-relink.util.js.map