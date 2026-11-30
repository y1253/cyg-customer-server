"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.qboPushState = qboPushState;
async function qboPushState(prisma, companyId) {
    if (!companyId)
        return 'OFF';
    const row = await prisma.quickBooksAccount.findUnique({
        where: { companyId },
        select: { updateQuickbooks: true, lastError: true },
    });
    if (!row?.updateQuickbooks)
        return 'OFF';
    return row.lastError ? 'RECONNECT' : 'ON';
}
//# sourceMappingURL=qbo-push-state.js.map