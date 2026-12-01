"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseQboRefs = parseQboRefs;
exports.reusablePayee = reusablePayee;
exports.reusableAccount = reusableAccount;
exports.rekeyAccounts = rekeyAccounts;
exports.rekeyPayee = rekeyPayee;
const PAYEE_TYPES = ['Vendor', 'Customer', 'Employee'];
function parseQboRefs(value) {
    const out = { payee: null, accounts: {} };
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return out;
    const v = value;
    const p = v.payee;
    if (p &&
        typeof p === 'object' &&
        typeof p.id === 'string' &&
        typeof p.type === 'string' &&
        PAYEE_TYPES.includes(p.type)) {
        out.payee = {
            name: typeof p.name === 'string' ? p.name : null,
            subNameId: typeof p.subNameId === 'number' ? p.subNameId : null,
            mix: p.mix === true,
            id: p.id,
            type: p.type,
        };
    }
    const a = v.accounts;
    if (a && typeof a === 'object' && !Array.isArray(a)) {
        for (const [category, id] of Object.entries(a))
            if (typeof id === 'string' && id)
                out.accounts[category] = id;
    }
    const bank = v.bank;
    if (bank && typeof bank === 'object' && typeof bank.id === 'string')
        out.bank = {
            id: bank.id,
            kind: bank.kind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK',
        };
    if (v.locked === true)
        out.locked = true;
    return out;
}
const sameName = (a, b) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
function reusablePayee(refs, key) {
    const p = refs.payee;
    if (!p)
        return null;
    if (!sameName(p.name, key.name) ||
        p.subNameId !== key.subNameId ||
        p.mix !== key.mix)
        return null;
    return { id: p.id, type: p.type };
}
function reusableAccount(refs, category, live) {
    const id = refs.accounts[category];
    return id && live.has(id) ? id : null;
}
function rekeyAccounts(refs, from, to) {
    const key = Object.keys(refs.accounts).find((c) => c.toLowerCase() === from.toLowerCase());
    if (key === undefined || key === to)
        return null;
    const accounts = { ...refs.accounts };
    const id = accounts[key];
    delete accounts[key];
    if (!(to in accounts))
        accounts[to] = id;
    return { ...refs, accounts };
}
function rekeyPayee(refs, now) {
    if (!refs.payee)
        return null;
    if (sameName(refs.payee.name, now.name) &&
        refs.payee.subNameId === now.subNameId)
        return null;
    return {
        ...refs,
        payee: { ...refs.payee, name: now.name, subNameId: now.subNameId },
    };
}
//# sourceMappingURL=qbo-refs.util.js.map