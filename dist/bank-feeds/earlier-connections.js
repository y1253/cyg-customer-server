"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.earlierConnections = earlierConnections;
async function earlierConnections(db, account, item) {
    if (!account.mask || !item.institutionId)
        return [];
    return db.plaidAccount.findMany({
        where: {
            id: { not: account.id },
            mask: account.mask,
            kind: account.kind,
            item: {
                bookId: item.bookId,
                institutionId: item.institutionId,
                deletedAt: { not: null },
            },
        },
        select: { id: true, qboAccountId: true },
        orderBy: { id: 'desc' },
    });
}
//# sourceMappingURL=earlier-connections.js.map