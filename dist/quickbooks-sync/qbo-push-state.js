"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.qboPushState = qboPushState;
exports.qboConnected = qboConnected;
async function qboPushState(prisma, companyId) {
    if (!companyId)
        return 'OFF';
    const row = await prisma.quickBooksAccount.findUnique({
        where: { companyId },
        select: { updateQuickbooks: true, lastError: true, transferOn: true },
    });
    if (!row?.updateQuickbooks || row.transferOn)
        return 'OFF';
    return row.lastError ? 'RECONNECT' : 'ON';
}
async function qboConnected(prisma, companyId) {
    if (!companyId)
        return false;
    const row = await prisma.quickBooksAccount.findUnique({
        where: { companyId },
        select: { id: true, transferOn: true },
    });
    return !!row && !row.transferOn;
}
//# sourceMappingURL=qbo-push-state.js.map