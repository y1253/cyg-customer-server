"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MIX_SUFFIX = exports.UNCATEGORIZED_INCOME = exports.UNCATEGORIZED_EXPENSE = void 0;
exports.familyLines = familyLines;
exports.foldTaxSplits = foldTaxSplits;
exports.qboTypeOf = qboTypeOf;
exports.qboCategoryName = qboCategoryName;
exports.qboAccountType = qboAccountType;
exports.qboText = qboText;
exports.qboPayeeName = qboPayeeName;
exports.qboPayeeOf = qboPayeeOf;
exports.ownPayeeSubNames = ownPayeeSubNames;
exports.pickQboAccount = pickQboAccount;
exports.qboGroupOf = qboGroupOf;
exports.qboEntityTypeFor = qboEntityTypeFor;
exports.qboProfileBody = qboProfileBody;
exports.qboProfileSame = qboProfileSame;
exports.repointEntity = repointEntity;
exports.qboQuote = qboQuote;
exports.familyHash = familyHash;
exports.inclusiveNetCents = inclusiveNetCents;
exports.qboBody = qboBody;
const node_crypto_1 = require("node:crypto");
const category_key_util_1 = require("../bookkeeping/category-key.util");
exports.UNCATEGORIZED_EXPENSE = 'Uncategorized Expense';
exports.UNCATEGORIZED_INCOME = 'Uncategorized Income';
const cents = (n) => Math.round(n * 100);
function familyLines(parent, splits) {
    const total = Math.abs(cents(parent.amount));
    const withClass = (c, customer, taxCode) => ({
        ...(c ? { className: c } : {}),
        ...(customer ? { customerName: customer } : {}),
        ...(taxCode ? { taxCode } : {}),
    });
    const parts = splits.map((s) => ({
        category: s.category,
        cents: Math.abs(cents(s.amount)),
        description: s.description,
        ...withClass(s.className || parent.className, s.customerName || parent.customerName, s.taxCode || parent.taxCode),
    }));
    const taken = parts.reduce((sum, p) => sum + p.cents, 0);
    const lines = [];
    if (total - taken > 0) {
        lines.push({
            category: parent.category,
            cents: total - taken,
            description: parent.description,
            ...withClass(parent.className, parent.customerName, parent.taxCode),
        });
    }
    for (const p of parts)
        if (p.cents > 0)
            lines.push(p);
    return lines;
}
function foldTaxSplits(splits, taxRuleIds, taxedSource) {
    const folded = splits.filter((s) => s.splitRuleId !== null &&
        taxRuleIds.has(s.splitRuleId) &&
        s.ruleSourceId !== null &&
        taxedSource(s.ruleSourceId));
    if (!folded.length)
        return [...splits];
    const gone = new Set(folded.map((s) => s.id));
    const extra = new Map();
    for (const s of folded)
        extra.set(s.ruleSourceId, (extra.get(s.ruleSourceId) ?? 0) + s.amount);
    return splits
        .filter((s) => !gone.has(s.id))
        .map((s) => extra.has(s.id)
        ? {
            ...s,
            amount: Math.round((s.amount + (extra.get(s.id) ?? 0)) * 100) / 100,
        }
        : s);
}
function qboTypeOf(family) {
    if (family.cents < 0)
        return 'Purchase';
    return family.kind === 'CREDIT_CARD' ? 'Purchase' : 'Deposit';
}
function qboCategoryName(category, moneyOut) {
    if (category === 'Uncategorized') {
        return moneyOut ? exports.UNCATEGORIZED_EXPENSE : exports.UNCATEGORIZED_INCOME;
    }
    return qboText(category);
}
function qboAccountType(name, type) {
    if (name === exports.UNCATEGORIZED_EXPENSE)
        return { AccountType: 'Expense' };
    if (name === exports.UNCATEGORIZED_INCOME)
        return { AccountType: 'Income' };
    switch (type) {
        case 'INCOME':
            return { AccountType: 'Income' };
        case 'ASSET':
            return { AccountType: 'Other Current Asset' };
        case 'LIABILITY':
            return { AccountType: 'Other Current Liability' };
        case 'EQUITY':
            return { AccountType: 'Equity' };
        case 'EXPENSE':
            return { AccountType: 'Expense' };
    }
}
function qboText(value, max = 100) {
    return value
        .replace(/[:\t\r\n]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .slice(0, max)
        .trim();
}
exports.MIX_SUFFIX = '-mix';
function qboPayeeName(name, mixed) {
    if (!mixed)
        return qboText(name);
    return `${qboText(name, 100 - exports.MIX_SUFFIX.length)}${exports.MIX_SUFFIX}`;
}
function qboPayeeOf(name, subName, lines) {
    if (!name?.trim())
        return null;
    if (new Set(lines.map((l) => l.category)).size > 1) {
        return qboPayeeName(name, true) || null;
    }
    return qboText(subName?.trim() || name) || null;
}
function ownPayeeSubNames(subs) {
    const byParent = new Map();
    for (const s of subs) {
        if (s.splitKey || s.rows <= 0)
            continue;
        const list = byParent.get(s.nameId) ?? [];
        list.push(s.id);
        byParent.set(s.nameId, list);
    }
    const own = new Set();
    for (const ids of byParent.values())
        if (ids.length >= 2)
            for (const id of ids)
                own.add(id);
    return own;
}
const EXACT_ONLY_TYPES = new Set([
    'Bank',
    'Credit Card',
    'Accounts Receivable',
    'Accounts Payable',
]);
const EXPENSE_TYPES = new Set([
    'Expense',
    'Other Expense',
    'Cost of Goods Sold',
]);
const INCOME_TYPES = new Set(['Income', 'Other Income']);
function pickQboAccount(wanted, accounts, moneyOut) {
    const lower = wanted.trim().toLowerCase();
    const spaced = (v) => v.replace(/:/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    const key = (0, category_key_util_1.categoryKey)(wanted);
    const tiers = [
        (a) => a.name.trim().toLowerCase() === lower,
        (a) => a.fqn.trim().toLowerCase() === lower || spaced(a.fqn) === lower,
        (a) => !!key &&
            !EXACT_ONLY_TYPES.has(a.type) &&
            ((0, category_key_util_1.categoryKey)(a.name) === key || (0, category_key_util_1.categoryKey)(a.fqn) === key),
    ];
    const side = moneyOut ? EXPENSE_TYPES : INCOME_TYPES;
    const rank = (a) => (side.has(a.type) ? 0 : 1);
    const idOf = (a) => Number(a.id) || Number.MAX_SAFE_INTEGER;
    for (const fits of tiers) {
        const found = accounts.filter(fits);
        if (!found.length)
            continue;
        return [...found].sort((x, y) => rank(x) - rank(y) || idOf(x) - idOf(y))[0];
    }
    return null;
}
function qboGroupOf(type, employeesKey) {
    if (type === 'Vendor')
        return 'SUPPLIER';
    if (type === 'Customer')
        return 'CUSTOMER';
    if (type === 'Employee')
        return employeesKey;
    return null;
}
function qboEntityTypeFor(group, moneyOut) {
    if (group === 'SUPPLIER')
        return 'Vendor';
    if (group === 'CUSTOMER')
        return 'Customer';
    return moneyOut ? 'Vendor' : 'Customer';
}
const isMobile = (label) => /mobile|cell/i.test(label);
function qboProfileBody(type, fields) {
    const of = (kind) => fields.filter((f) => f.kind === kind);
    const phones = of('PHONE');
    const mobile = phones.find((p) => isMobile(p.label));
    const primary = phones.find((p) => p !== mobile) ?? null;
    const [email, address, website] = ['EMAIL', 'ADDRESS', 'WEBSITE'].map((k) => of(k)[0]);
    const used = new Set([primary, mobile, email, address, website]);
    const notes = fields
        .filter((f) => !used.has(f))
        .map((f) => (f.label ? `${f.label}: ${f.value}` : f.value))
        .join('\n');
    const body = {
        PrimaryPhone: { FreeFormNumber: (primary?.value ?? '').slice(0, 30) },
        Mobile: { FreeFormNumber: (mobile?.value ?? '').slice(0, 30) },
        PrimaryEmailAddr: { Address: (email?.value ?? '').slice(0, 100) },
    };
    if (type === 'Employee') {
        body.PrimaryAddr = { Line1: (address?.value ?? '').slice(0, 500) };
        return body;
    }
    body.BillAddr = { Line1: (address?.value ?? '').slice(0, 500) };
    body.WebAddr = { URI: (website?.value ?? '').slice(0, 1000) };
    body.Notes = notes.slice(0, 2000);
    return body;
}
function qboProfileSame(entity, body) {
    const get = (o, k) => {
        const v = o?.[k];
        return typeof v === 'string' ? v : '';
    };
    for (const [key, value] of Object.entries(body)) {
        if (typeof value === 'string') {
            if (get(entity, key) !== value)
                return false;
            continue;
        }
        for (const [k, v] of Object.entries(value)) {
            if (get(entity[key], k) !== v)
                return false;
        }
    }
    return true;
}
const refId = (ref) => {
    const v = ref?.value;
    return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
};
function repointEntity(type, txn, fromId, to) {
    const syncToken = typeof txn.SyncToken === 'string' ? { SyncToken: txn.SyncToken } : {};
    const ref = { value: to.id, type: to.type };
    const required = (keys) => Object.fromEntries(keys.filter((k) => txn[k] !== undefined).map((k) => [k, txn[k]]));
    if (type === 'Purchase') {
        if (refId(txn.EntityRef) !== fromId)
            return null;
        return {
            ...syncToken,
            ...required(['PaymentType', 'AccountRef']),
            EntityRef: ref,
        };
    }
    const lines = Array.isArray(txn.Line)
        ? txn.Line
        : [];
    let changed = false;
    const Line = lines.map((line) => {
        const detail = line.DepositLineDetail;
        if (!detail || refId(detail.Entity) !== fromId)
            return line;
        changed = true;
        return { ...line, DepositLineDetail: { ...detail, Entity: ref } };
    });
    return changed
        ? { ...syncToken, ...required(['DepositToAccountRef']), Line }
        : null;
}
function qboQuote(value) {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}
function familyHash(family) {
    const key = {
        type: qboTypeOf(family),
        date: family.date,
        cents: family.cents,
        name: family.name,
        account: family.plaidAccountId,
        lines: family.lines.map((l) => {
            const key = l.className
                ? [l.category, l.cents, l.description, l.className]
                : [l.category, l.cents, l.description];
            if (l.customerName)
                key.push({ customer: l.customerName });
            if (l.taxCode)
                key.push({ tax: l.taxCode });
            return key;
        }),
        ...(family.memo ? { memo: family.memo } : {}),
        ...(family.fields?.length
            ? { fields: family.fields.map((f) => [f.ref, f.value]) }
            : {}),
        ...(family.location ? { location: family.location } : {}),
    };
    return (0, node_crypto_1.createHash)('sha256').update(JSON.stringify(key)).digest('hex');
}
function inclusiveNetCents(gross, rates) {
    const sum = rates.reduce((a, r) => a + r, 0);
    if (!sum)
        return gross;
    return Math.round((gross * 100) / (100 + sum));
}
const money = (c) => Number((c / 100).toFixed(2));
function qboBody(family, refs, omit = {}) {
    const moneyOut = family.cents < 0;
    const note = qboText(`${family.memo?.trim() || family.description} · bank feed ${family.externalId}`, 4000);
    const lines = omit.taxes && family.untaxedLines ? family.untaxedLines : family.lines;
    const taxOf = (l) => !omit.taxes && l.taxCode ? refs.taxCodes?.get(l.taxCode) : undefined;
    const taxed = lines.some((l) => taxOf(l));
    const amounts = (l) => {
        const tax = taxed ? taxOf(l) : undefined;
        if (!tax)
            return { Amount: money(l.cents) };
        return {
            Amount: money(inclusiveNetCents(l.cents, tax.rates)),
            TaxInclusiveAmt: money(l.cents),
        };
    };
    const taxRef = (l, deposit) => {
        const tax = taxed ? taxOf(l) : undefined;
        if (!tax)
            return {};
        return {
            TaxCodeRef: { value: tax.id },
            ...(deposit ? { TaxApplicableOn: 'Sales' } : {}),
        };
    };
    const taxHeader = taxed ? { GlobalTaxCalculation: 'TaxInclusive' } : {};
    const accountOf = (category) => {
        const id = refs.accountIds.get(qboCategoryName(category, moneyOut));
        if (!id)
            throw new Error(`No QuickBooks account for "${category}"`);
        return id;
    };
    const classRef = (l) => {
        const id = !omit.classes && l.className
            ? refs.classIds?.get(l.className)
            : undefined;
        return id ? { ClassRef: { value: id } } : {};
    };
    const custom = !omit.fields && family.fields?.length
        ? {
            CustomField: family.fields.map((f) => ({
                DefinitionId: f.ref,
                Type: 'StringType',
                StringValue: f.value.slice(0, 255),
            })),
        }
        : {};
    const department = !omit.locations && refs.departmentId
        ? { DepartmentRef: { value: refs.departmentId } }
        : {};
    const customerRef = (l) => {
        const id = !omit.customers && l.customerName
            ? refs.customerIds?.get(l.customerName)
            : undefined;
        return id ? { CustomerRef: { value: id } } : {};
    };
    if (qboTypeOf(family) === 'Deposit') {
        return {
            DepositToAccountRef: { value: refs.bankAccountId },
            TxnDate: family.date,
            PrivateNote: note,
            ...taxHeader,
            ...custom,
            ...department,
            Line: lines.map((l) => ({
                DetailType: 'DepositLineDetail',
                ...amounts(l),
                ...(l.description ? { Description: qboText(l.description, 4000) } : {}),
                DepositLineDetail: {
                    AccountRef: { value: accountOf(l.category) },
                    ...(refs.entity
                        ? { Entity: { value: refs.entity.id, type: refs.entity.type } }
                        : {}),
                    ...classRef(l),
                    ...taxRef(l, true),
                },
            })),
        };
    }
    return {
        PaymentType: family.kind === 'CREDIT_CARD' ? 'CreditCard' : 'Cash',
        AccountRef: { value: refs.bankAccountId },
        TxnDate: family.date,
        PrivateNote: note,
        ...(!moneyOut ? { Credit: true } : {}),
        ...(refs.entity
            ? { EntityRef: { value: refs.entity.id, type: refs.entity.type } }
            : {}),
        ...taxHeader,
        ...custom,
        ...department,
        Line: lines.map((l) => ({
            DetailType: 'AccountBasedExpenseLineDetail',
            ...amounts(l),
            ...(l.description ? { Description: qboText(l.description, 4000) } : {}),
            AccountBasedExpenseLineDetail: {
                AccountRef: { value: accountOf(l.category) },
                ...classRef(l),
                ...customerRef(l),
                ...taxRef(l, false),
            },
        })),
    };
}
//# sourceMappingURL=qbo-mapping.util.js.map