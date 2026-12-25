"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseNumber = parseNumber;
exports.lines = lines;
exports.accountFromFilename = accountFromFilename;
exports.readTableStatement = readTableStatement;
exports.tableWords = tableWords;
const chart_of_accounts_1 = require("../chart-of-accounts");
const MIN_ROWS = 5;
const MIN_CLEAN = 0.9;
const DENSE = 0.6;
const MIN_CHAIN = 0.9;
const DATE_LABEL = /\bdate\b/i;
const AMOUNT_LABEL = /^(amount|montant)$/i;
const DEBIT_LABEL = /^(debits?|withdrawals?|retraits?|débits?)$/i;
const CREDIT_LABEL = /^(credits?|deposits?|dépôts?|crédits?)$/i;
const OPENING = /\b(opening|beginning|starting|previous) balance\b|\bbalance (forward|brought forward)\b|\bsolde (d'ouverture|précédent|reporté)\b/i;
const CLOSING = /\b(ending|closing|new) balance\b|\bsolde (de clôture|de fermeture)\b|\bnouveau solde\b/i;
const NUMBER = /^\(?[-+]?\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\)?-?$/;
function parseNumber(text) {
    const t = text.trim();
    if (!NUMBER.test(t))
        return null;
    const negative = /^\(.*\)$/.test(t) || /^-/.test(t) || /-$/.test(t);
    const n = Number(t.replace(/[()$,+-]/g, ''));
    if (!Number.isFinite(n))
        return null;
    return negative ? -n : n;
}
function dateParts(text) {
    let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if (m)
        return { parts: [+m[1], +m[2], +m[3]], iso: false };
    m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (m)
        return { parts: [+m[2], +m[3], +m[1]], iso: true };
    return null;
}
function isoDate(d, dayFirst) {
    const [a, b, year] = d.parts;
    const [month, day] = d.iso || !dayFirst ? [a, b] : [b, a];
    if (month < 1 || month > 12 || day < 1 || day > 31)
        return null;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
function lines(words) {
    const list = words.filter((w) => w.text.trim());
    if (!list.length)
        return [];
    const sizes = list.map((w) => w.size).sort((a, b) => a - b);
    const median = sizes[Math.floor(sizes.length / 2)] || 10;
    const sorted = [...list].sort((a, b) => a.y - b.y || a.x0 - b.x0);
    const out = [];
    for (const w of sorted) {
        const line = out[out.length - 1];
        if (line && Math.abs(line[0].y - w.y) <= Math.max(2, median * 0.4))
            line.push(w);
        else
            out.push([w]);
    }
    return out.map((l) => l.sort((a, b) => a.x0 - b.x0));
}
function header(line) {
    const text = line.map((w) => w.text).join(' ');
    if (!DATE_LABEL.test(text))
        return null;
    const find = (re) => line.find((w) => re.test(w.text)) ?? null;
    const h = {
        date: find(/^date$/i),
        description: find(/^(description|details?|memo|libellé)$/i),
        amount: find(AMOUNT_LABEL),
        debit: find(DEBIT_LABEL),
        credit: find(CREDIT_LABEL),
        balance: find(/^(balance|solde)$/i),
        type: find(/^type$/i),
        details: find(/^details$/i),
    };
    if (h.description?.text.toLowerCase() === 'details') {
        h.description = find(/^(description|memo|libellé)$/i);
    }
    if (!h.amount && !(h.debit && h.credit))
        return null;
    if (line.some((w) => parseNumber(w.text) !== null))
        return null;
    return h;
}
function columns(rows, tol) {
    const edges = rows
        .flatMap((r) => r.words
        .filter((w) => w !== r.dateWord && parseNumber(w.text) !== null)
        .map((w) => w.x1))
        .sort((a, b) => a - b);
    const groups = [];
    for (const x of edges) {
        const g = groups[groups.length - 1];
        if (g && x - g[g.length - 1] <= tol)
            g.push(x);
        else
            groups.push([x]);
    }
    return groups.map((g) => g[Math.floor(g.length / 2)]);
}
function at(row, x, tol) {
    return (row.words.find((w) => w !== row.dateWord &&
        Math.abs(w.x1 - x) <= tol &&
        parseNumber(w.text) !== null) ?? null);
}
const cents = (n) => Math.round(n * 100);
function chainScore(values) {
    let fwd = 0;
    let back = 0;
    let links = 0;
    for (let i = 1; i < values.length; i++) {
        const p = values[i - 1];
        const c = values[i];
        if (p.balance === null || c.balance === null)
            continue;
        if (p.amount === null || c.amount === null)
            continue;
        links++;
        if (cents(p.balance) + cents(c.amount) === cents(c.balance))
            fwd++;
        if (cents(c.balance) + cents(p.amount) === cents(p.balance))
            back++;
    }
    return { ok: Math.max(fwd, back), links };
}
function accountFromFilename(filename) {
    const m = /^([A-Za-z][A-Za-z&]{1,24})[ _-]?(\d{4})(?!\d)/.exec(filename.trim());
    if (!m)
        return null;
    const [, bank, last4] = m;
    if (/^(19|20)\d\d$/.test(last4))
        return null;
    if (/^(statement|statements|activity|export|account|accounts|bank|transactions?|file|download|document|scan|page|report)$/i.test(bank))
        return null;
    const name = bank.length <= 4
        ? bank.toUpperCase()
        : bank[0].toUpperCase() + bank.slice(1);
    return { bankName: name, accountName: `${name} ${last4}` };
}
function readTableStatement(pages, filename) {
    const pageLines = pages.map((p) => lines(p));
    let head = null;
    for (const line of (pageLines[0] ?? []).slice(0, 10)) {
        head = header(line);
        if (head)
            break;
    }
    if (!head)
        return null;
    const rows = [];
    let total = 0;
    let clean = 0;
    pageLines.forEach((ls, page) => {
        for (const line of ls) {
            total++;
            if (header(line)) {
                clean++;
                continue;
            }
            const dateIndex = line
                .slice(0, 3)
                .findIndex((w) => dateParts(w.text) !== null);
            if (dateIndex >= 0) {
                const dateWord = line[dateIndex];
                rows.push({
                    page,
                    date: dateParts(dateWord.text),
                    dateWord,
                    words: line,
                    extra: [],
                });
                clean++;
                continue;
            }
            if (rows.length && !line.some((w) => parseNumber(w.text) !== null)) {
                rows[rows.length - 1].extra.push(line.map((w) => w.text).join(' '));
                clean++;
            }
        }
    });
    if (rows.length < MIN_ROWS || clean < total * MIN_CLEAN)
        return null;
    const sizes = rows.map((r) => r.dateWord.size).sort((a, b) => a - b);
    const size = sizes[Math.floor(sizes.length / 2)] || 10;
    const tol = Math.max(2, size * 0.6);
    const dayFirst = rows.some((r) => !r.date.iso && r.date.parts[0] > 12);
    const cols = columns(rows, tol);
    const dense = cols.filter((x) => rows.filter((r) => at(r, x, tol)).length >= rows.length * DENSE);
    const valueAt = (r, x) => {
        if (x === null)
            return null;
        const w = at(r, x, tol);
        return w ? parseNumber(w.text) : null;
    };
    let amountX = null;
    let balanceX = null;
    let best = 0;
    for (const a of dense) {
        for (const b of dense) {
            if (a === b)
                continue;
            const s = chainScore(rows.map((r) => ({ amount: valueAt(r, a), balance: valueAt(r, b) })));
            if (s.links >= 3 && s.ok >= s.links * MIN_CHAIN && s.ok > best) {
                best = s.ok;
                amountX = a;
                balanceX = b;
            }
        }
    }
    const nearest = (label) => {
        if (!label)
            return null;
        const mid = (label.x0 + label.x1) / 2;
        let pick = null;
        for (const x of cols) {
            if (pick === null || Math.abs(x - mid) < Math.abs(pick - mid))
                pick = x;
        }
        return pick;
    };
    let debitX = null;
    let creditX = null;
    if (amountX === null) {
        if (head.amount) {
            amountX = nearest(head.amount);
            balanceX = head.balance ? nearest(head.balance) : null;
        }
        else if (head.debit && head.credit) {
            debitX = nearest(head.debit);
            creditX = nearest(head.credit);
            balanceX = head.balance ? nearest(head.balance) : null;
            if (debitX === creditX)
                return null;
        }
        if (amountX === null && (debitX === null || creditX === null))
            return null;
        if (balanceX === amountX)
            balanceX = null;
    }
    const inColumn = (w, label) => !!label &&
        Math.abs(w.x0 - label.x0) <= tol * 2 &&
        /^[A-Z][A-Z_]*$/.test(w.text);
    const moneyXs = [amountX, balanceX, debitX, creditX].filter((x) => x !== null);
    const rightmost = Math.max(...moneyXs);
    const readings = pages.map(() => ({
        isBankStatement: true,
        hasItemImages: false,
        accountName: null,
        accountNumber: null,
        accountKind: null,
        currency: null,
        bankName: null,
        periodStart: null,
        periodEnd: null,
        stated: {
            openingBalance: null,
            closingBalance: null,
            totalDeposits: null,
            totalWithdrawals: null,
            depositCount: null,
            withdrawalCount: null,
            totalsScope: null,
        },
        transactions: [],
    }));
    const types = pages.map(() => []);
    const dates = [];
    let count = 0;
    const unsigned = amountX !== null &&
        rows.every((r) => {
            const v = valueAt(r, amountX);
            return v === null || v >= 0;
        });
    for (const r of rows) {
        const date = isoDate(r.date, dayFirst);
        if (!date)
            return null;
        dates.push(date);
        const claimed = new Set([r.dateWord]);
        const claim = (x) => {
            if (x === null)
                return null;
            const w = at(r, x, tol);
            if (!w)
                return null;
            claimed.add(w);
            return parseNumber(w.text);
        };
        let amount = claim(amountX);
        const balance = claim(balanceX);
        if (debitX !== null && creditX !== null) {
            const d = claim(debitX);
            const c = claim(creditX);
            amount = d === null && c === null ? null : (c ?? 0) - Math.abs(d ?? 0);
        }
        let type = null;
        let details = null;
        for (const w of r.words) {
            if (claimed.has(w))
                continue;
            if (head.type && inColumn(w, head.type)) {
                type = w.text;
                claimed.add(w);
            }
            else if (head.details && inColumn(w, head.details)) {
                details = w.text;
                claimed.add(w);
            }
        }
        const description = [
            ...r.words
                .filter((w) => !claimed.has(w) && w.x0 < rightmost)
                .map((w) => w.text),
            ...r.extra,
        ]
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
        const reading = readings[r.page];
        if (amount === null) {
            if (balance !== null && OPENING.test(description)) {
                reading.stated.openingBalance ??= balance;
                continue;
            }
            if (balance !== null && CLOSING.test(description)) {
                reading.stated.closingBalance = balance;
                continue;
            }
            return null;
        }
        if (unsigned && details) {
            if (/^(DEBIT|CHECK|DR|WITHDRAWAL)$/i.test(details)) {
                amount = -Math.abs(amount);
            }
        }
        const t = {
            pendingDate: null,
            postingDate: date,
            description: description || (type ?? 'Transaction'),
            name: null,
            amount,
            balanceAfter: balance,
            offsetAccount: chart_of_accounts_1.UNCATEGORIZED,
        };
        reading.transactions.push(t);
        types[r.page].push(type);
        count++;
    }
    if (count < MIN_ROWS)
        return null;
    const sorted = [...dates].sort();
    const account = accountFromFilename(filename);
    readings[0].periodStart = sorted[0];
    readings[0].periodEnd = sorted[sorted.length - 1];
    readings[0].bankName = account?.bankName ?? null;
    readings[0].accountName = account?.accountName ?? null;
    return { pages: readings, types, rows: count };
}
async function tableWords(pdf) {
    try {
        const mupdf = await import('mupdf');
        const doc = mupdf.Document.openDocument(pdf, 'application/pdf');
        try {
            if (doc.needsPassword())
                return null;
            const out = [];
            const count = doc.countPages();
            for (let i = 0; i < count; i++) {
                const page = doc.loadPage(i);
                const words = [];
                try {
                    const st = page.toStructuredText('preserve-whitespace');
                    try {
                        let current = null;
                        const flush = () => {
                            if (current && current.text.trim())
                                words.push(current);
                            current = null;
                        };
                        st.walk({
                            beginLine: () => flush(),
                            onChar: (c, origin, _font, size, quad) => {
                                if (/\s/.test(c))
                                    return flush();
                                if (!current) {
                                    current = {
                                        text: '',
                                        x0: quad[0],
                                        x1: quad[2],
                                        y: origin[1],
                                        size,
                                    };
                                }
                                current.text += c;
                                current.x1 = Math.max(current.x1, quad[2], quad[6]);
                            },
                            endLine: () => flush(),
                        });
                        flush();
                    }
                    finally {
                        st.destroy();
                    }
                }
                catch {
                }
                finally {
                    page.destroy();
                }
                out.push(words);
            }
            return out;
        }
        finally {
            doc.destroy();
        }
    }
    catch {
        return null;
    }
}
//# sourceMappingURL=table-statement.js.map