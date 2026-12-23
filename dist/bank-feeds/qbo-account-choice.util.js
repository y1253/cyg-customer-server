"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.qboTypeForKind = void 0;
exports.changedChoices = changedChoices;
exports.qboChoiceProblem = qboChoiceProblem;
const qboTypeForKind = (kind) => kind === 'CREDIT_CARD' ? 'Credit Card' : 'Bank';
exports.qboTypeForKind = qboTypeForKind;
const key = (name) => name.trim().toLowerCase();
function changedChoices(own, choices) {
    const now = new Map(own.map((a) => [a.id, a.qboAccountId]));
    return choices.filter((c) => !!c.qboCreate ||
        (c.qboAccountId !== undefined && c.qboAccountId !== now.get(c.id)));
}
function qboChoiceProblem(own, choices, live, usedElsewhere) {
    const byId = new Map(own.map((a) => [a.id, a]));
    const liveById = new Map(live.map((a) => [a.id, a]));
    const names = new Set(live.map((a) => key(a.name)));
    const final = new Map(own.map((a) => [a.id, a.qboAccountId]));
    for (const c of changedChoices(own, choices)) {
        const account = byId.get(c.id);
        if (!account)
            return 'Account not found';
        const wanted = (0, exports.qboTypeForKind)(account.kind);
        if (c.qboCreate) {
            if (c.qboCreate.type !== wanted)
                return `${account.name} is a ${wanted.toLowerCase()} account, so its QuickBooks account must be a ${wanted} account.`;
            const name = key(c.qboCreate.name);
            if (names.has(name))
                return `QuickBooks already has an account called "${c.qboCreate.name.trim()}" — choose it from the list.`;
            names.add(name);
            final.set(c.id, null);
            continue;
        }
        if (!c.qboAccountId) {
            final.set(c.id, null);
            continue;
        }
        const picked = liveById.get(c.qboAccountId);
        if (!picked)
            return `QuickBooks no longer has the account picked for ${account.name}.`;
        if (picked.type !== wanted)
            return `"${picked.name}" is a ${picked.type} account in QuickBooks, but ${account.name} needs a ${wanted} account.`;
        const user = usedElsewhere.get(picked.id);
        if (user)
            return `"${picked.name}" is already used by ${user}.`;
        final.set(c.id, picked.id);
    }
    const used = new Set();
    for (const id of final.values()) {
        if (!id)
            continue;
        if (used.has(id))
            return `"${liveById.get(id)?.name ?? 'That account'}" is picked for two bank accounts.`;
        used.add(id);
    }
    return null;
}
//# sourceMappingURL=qbo-account-choice.util.js.map