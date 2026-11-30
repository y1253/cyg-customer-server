"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mergeNamesAndQuickBooks = mergeNamesAndQuickBooks;
exports.staffNames = staffNames;
const qbo_refs_1 = require("../quickbooks-sync/qbo-refs");
async function mergeNamesAndQuickBooks(prisma, subNames, qbo, scope, input) {
    const moved = await (0, qbo_refs_1.pushedRowsOf)(prisma, scope.bookId, {
        name: input.from ?? null,
        subNameId: input.fromSubNameId ?? null,
    });
    await subNames.merge(scope, input);
    await (0, qbo_refs_1.rekeyQboPayees)(prisma, moved);
    qbo.syncSoon(scope.bookId);
}
async function staffNames(tax, subNames, scope) {
    const [view, subs] = await Promise.all([
        tax.names(scope),
        subNames.list(scope),
    ]);
    const subsOf = new Map();
    for (const s of subs) {
        const key = s.parent.toLowerCase();
        const list = subsOf.get(key) ?? [];
        list.push({
            id: s.id,
            name: s.name,
            category: s.category,
            rows: s.rows,
            total: s.total,
        });
        subsOf.set(key, list);
    }
    return view.names.map((n) => {
        const own = subsOf.get(n.name.toLowerCase()) ?? [];
        return {
            name: n.name,
            category: n.category,
            rows: n.rows,
            total: n.total,
            group: n.group,
            wrapper: own.length > 0,
            unclarified: n.unclarified === true,
            subNames: own,
        };
    });
}
//# sourceMappingURL=merge-names.js.map