"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.POSTS_WHERE = exports.isIncoming = exports.isRecordOnly = exports.RECORD_ONLY = void 0;
exports.accrualAccount = accrualAccount;
exports.accrualAmount = accrualAmount;
exports.entryFor = entryFor;
const client_1 = require("@prisma/client");
const ledger_util_1 = require("./ledger.util");
exports.RECORD_ONLY = [
    client_1.AccrualType.ESTIMATE,
    client_1.AccrualType.PURCHASE_ORDER,
];
const isRecordOnly = (t) => !!t && exports.RECORD_ONLY.includes(t);
exports.isRecordOnly = isRecordOnly;
const isIncoming = (t) => t === client_1.AccrualType.INVOICE || t === client_1.AccrualType.ESTIMATE;
exports.isIncoming = isIncoming;
function accrualAccount(type, party) {
    return `${party.trim()} - ${(0, exports.isIncoming)(type) ? 'Receivable' : 'Payable'}`;
}
function accrualAmount(type, amount) {
    const abs = Math.abs(amount);
    return (0, exports.isIncoming)(type) ? abs : -abs;
}
function entryFor(amount, bankAccount, offsetAccount, accrualType) {
    return (0, exports.isRecordOnly)(accrualType)
        ? { debitAccount: bankAccount, creditAccount: bankAccount }
        : (0, ledger_util_1.doubleEntry)(amount, bankAccount, offsetAccount);
}
exports.POSTS_WHERE = {
    OR: [{ accrualType: null }, { accrualType: { notIn: exports.RECORD_ONLY } }],
};
//# sourceMappingURL=accruals.util.js.map