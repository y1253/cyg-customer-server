"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.rekeyQboAccounts = rekeyQboAccounts;
exports.pushedRowsOf = pushedRowsOf;
exports.rekeyQboPayees = rekeyQboPayees;
const client_1 = require("@prisma/client");
const qbo_refs_util_1 = require("./qbo-refs.util");
async function rekeyQboAccounts(db, bookId, from, to) {
    if (!from || !to || from === to)
        return 0;
    const rows = await db.bankTransaction.findMany({
        where: { bookId, splitOfId: null, qboRefs: { not: client_1.Prisma.DbNull } },
        select: { id: true, qboRefs: true },
    });
    let changed = 0;
    for (const r of rows) {
        const next = (0, qbo_refs_util_1.rekeyAccounts)((0, qbo_refs_util_1.parseQboRefs)(r.qboRefs), from, to);
        if (!next)
            continue;
        await db.bankTransaction.update({
            where: { id: r.id },
            data: { qboRefs: next },
        });
        changed++;
    }
    return changed;
}
async function pushedRowsOf(db, bookId, of) {
    const or = [];
    if (of.name)
        or.push({ name: of.name }, { splits: { some: { name: of.name } } });
    if (of.subNameId)
        or.push({ subNameId: of.subNameId }, { splits: { some: { subNameId: of.subNameId } } });
    if (!or.length)
        return [];
    const rows = await db.bankTransaction.findMany({
        where: {
            bookId,
            splitOfId: null,
            qboRefs: { not: client_1.Prisma.DbNull },
            OR: or,
        },
        select: { id: true },
    });
    return rows.map((r) => r.id);
}
async function rekeyQboPayees(db, ids) {
    if (!ids.length)
        return 0;
    const rows = await db.bankTransaction.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true, subNameId: true, qboRefs: true },
    });
    let changed = 0;
    for (const r of rows) {
        const next = (0, qbo_refs_util_1.rekeyPayee)((0, qbo_refs_util_1.parseQboRefs)(r.qboRefs), r);
        if (!next)
            continue;
        await db.bankTransaction.update({
            where: { id: r.id },
            data: { qboRefs: next },
        });
        changed++;
    }
    return changed;
}
//# sourceMappingURL=qbo-refs.js.map