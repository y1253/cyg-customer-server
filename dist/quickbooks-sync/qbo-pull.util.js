"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.monthLabel = exports.payeeKey = exports.LOOK_ALIKE_MIN = void 0;
exports.cleanPullTxns = cleanPullTxns;
exports.lookAlikeKey = lookAlikeKey;
exports.sameBusiness = sameBusiness;
exports.mixBase = mixBase;
exports.groupLookAlikes = groupLookAlikes;
exports.parentNameOf = parentNameOf;
exports.payeeCategories = payeeCategories;
exports.changedInQbo = changedInQbo;
exports.receivableRefile = receivableRefile;
exports.monthBounds = monthBounds;
const PAYEE_TYPES = ['Vendor', 'Customer', 'Employee'];
const str = (v, max = 191) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
function cleanPullTxns(input) {
    if (!Array.isArray(input))
        return [];
    const out = [];
    for (const raw of input) {
        if (!raw || typeof raw !== 'object')
            continue;
        const qboId = str(raw.qboId, 32);
        const date = typeof raw.date === 'string' ? raw.date.slice(0, 10) : '';
        const cents = Math.round(Number(raw.cents));
        if (!qboId ||
            !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            !Number.isFinite(cents) ||
            !cents)
            continue;
        const p = raw.payee;
        const payee = p &&
            typeof p === 'object' &&
            str(p.id, 32) &&
            str(p.name, 100) &&
            PAYEE_TYPES.includes(String(p.type))
            ? {
                id: str(p.id, 32),
                type: p.type,
                name: str(p.name, 100),
            }
            : null;
        const lines = Array.isArray(raw.lines)
            ? raw.lines.flatMap((l) => {
                const category = str(l?.category, 120);
                const c = Math.abs(Math.round(Number(l?.cents)));
                if (!category || !Number.isFinite(c))
                    return [];
                const source = str(l.sourceCategory, 120);
                return [
                    {
                        accountId: str(l.accountId, 32),
                        category,
                        categoryType: str(l.categoryType, 64),
                        cents: c,
                        ...(source ? { sourceCategory: source } : {}),
                    },
                ];
            })
            : [];
        out.push({
            qboId,
            type: raw.type === 'Deposit' ? 'Deposit' : 'Purchase',
            date,
            cents,
            bankAccountId: str(raw.bankAccountId, 32),
            bankAccountName: str(raw.bankAccountName),
            bankKind: raw.bankKind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK',
            payee,
            lines,
            memo: str(raw.memo, 512),
            updatedAt: str(raw.updatedAt, 40),
            locked: raw.locked === true,
        });
    }
    return out;
}
function lookAlikeKey(name) {
    return name
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}
exports.LOOK_ALIKE_MIN = 12;
function sameBusiness(a, b) {
    const ka = lookAlikeKey(a);
    const kb = lookAlikeKey(b);
    if (!ka || !kb)
        return false;
    if (ka === kb)
        return true;
    const dash = (x, y) => {
        const i = x.indexOf(' - ');
        return i > 0 && lookAlikeKey(x.slice(0, i)) === lookAlikeKey(y);
    };
    if (dash(a, b) || dash(b, a))
        return true;
    const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
    return short.length >= exports.LOOK_ALIKE_MIN && long.startsWith(short);
}
function mixBase(name) {
    const m = /^(.+?)-mix$/i.exec(name.trim());
    return m ? m[1].trim() : null;
}
function groupLookAlikes(names) {
    const parent = names.map((_, i) => i);
    const find = (i) => parent[i] === i ? i : (parent[i] = find(parent[i]));
    for (let i = 0; i < names.length; i++)
        for (let j = i + 1; j < names.length; j++)
            if (sameBusiness(names[i], names[j]))
                parent[find(j)] = find(i);
    const groups = new Map();
    names.forEach((_, i) => {
        const root = find(i);
        groups.set(root, [...(groups.get(root) ?? []), i]);
    });
    return [...groups.values()];
}
const words = (name) => name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
function parentNameOf(members) {
    const top = [...members].sort((a, b) => b.count - a.count)[0];
    if (members.length < 2)
        return top.name;
    const lists = members.map((m) => words(m.name).map((w) => w.toLowerCase()));
    let n = 0;
    while (lists.every((l) => n < l.length && l[n] === lists[0][n]))
        n++;
    const exact = members.find((m, i) => lists[i].length === n);
    if (exact)
        return exact.name;
    const prefix = top.name.normalize('NFD').replace(/[̀-ͯ]/g, '');
    let seen = 0;
    let end = 0;
    for (const m of prefix.matchAll(/[A-Za-z0-9]+/g)) {
        if (seen === n)
            break;
        seen++;
        end = m.index + m[0].length;
    }
    const start = top.name.slice(0, end).trim();
    return start.length >= 8 ? start : top.name;
}
function payeeCategories(txns) {
    const counts = new Map();
    for (const t of txns) {
        if (!t.payee)
            continue;
        const key = (0, exports.payeeKey)(t.payee);
        const entry = counts.get(key) ?? {
            payee: t.payee,
            cats: new Map(),
            count: 0,
        };
        entry.count++;
        for (const l of t.lines)
            entry.cats.set(l.category, (entry.cats.get(l.category) ?? 0) + 1);
        counts.set(key, entry);
    }
    const out = new Map();
    for (const [key, e] of counts)
        out.set(key, {
            payee: e.payee,
            count: e.count,
            categories: [...e.cats.entries()]
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                .map(([c]) => c),
        });
    return out;
}
const payeeKey = (p) => `${p.type}:${p.id}`;
exports.payeeKey = payeeKey;
function changedInQbo(updatedAt, syncedAt) {
    if (!syncedAt)
        return true;
    const t = updatedAt ? Date.parse(updatedAt) : NaN;
    return Number.isFinite(t) && t > syncedAt.getTime() + 60_000;
}
function receivableRefile(t, rowCategory, ours) {
    const first = t.lines[0];
    if (!rowCategory || !first?.sourceCategory)
        return false;
    const row = rowCategory.trim().toLowerCase();
    return (t.lines.some((l) => !!l.sourceCategory &&
        [l.sourceCategory, ours(l.sourceCategory)].some((c) => c.trim().toLowerCase() === row)) && ours(first.category).trim().toLowerCase() !== row);
}
function monthBounds(date) {
    const [y, m] = date.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const mm = String(m).padStart(2, '0');
    return {
        start: `${y}-${mm}-01`,
        end: `${y}-${mm}-${String(last).padStart(2, '0')}`,
    };
}
const MONTHS = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
];
const monthLabel = (date) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
exports.monthLabel = monthLabel;
//# sourceMappingURL=qbo-pull.util.js.map