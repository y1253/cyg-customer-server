"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.takeOverRow = takeOverRow;
const ledger_util_1 = require("./ledger.util");
async function takeOverRow(tx, keepId, place, options = {}) {
    const keep = await tx.bankTransaction.findUniqueOrThrow({
        where: { id: keepId },
        select: {
            amount: true,
            offsetAccount: true,
            splits: { select: { id: true, amount: true, offsetAccount: true } },
        },
    });
    if (options.dropId) {
        await tx.transactionAttachment.updateMany({
            where: { transactionId: options.dropId },
            data: { transactionId: keepId },
        });
        await tx.bankTransaction.delete({ where: { id: options.dropId } });
    }
    const { accountName, externalId, description, ...at } = place;
    await tx.bankTransaction.update({
        where: { id: keepId },
        data: {
            ...at,
            externalId,
            description: description.slice(0, 512),
            ...(0, ledger_util_1.doubleEntry)(Number(keep.amount), accountName, keep.offsetAccount),
            ...options.data,
        },
    });
    for (const s of keep.splits)
        await tx.bankTransaction.update({
            where: { id: s.id },
            data: {
                ...at,
                ...(0, ledger_util_1.doubleEntry)(Number(keep.amount), accountName, s.offsetAccount),
            },
        });
}
//# sourceMappingURL=row-takeover.js.map