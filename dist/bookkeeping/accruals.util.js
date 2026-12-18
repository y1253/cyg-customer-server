"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.POSTS_WHERE = exports.isIncoming = exports.isRecordOnly = exports.RECORD_ONLY = void 0;
exports.accrualAccount = accrualAccount;
exports.accrualAmount = accrualAmount;
exports.entryFor = entryFor;
exports.bankSideOf = bankSideOf;
exports.grownTotal = grownTotal;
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
    if ((0, exports.isRecordOnly)(accrualType)) {
        return { debitAccount: bankAccount, creditAccount: bankAccount };
    }
    const sign = accrualType ? ((0, exports.isIncoming)(accrualType) ? 1 : -1) : amount;
    return (0, ledger_util_1.doubleEntry)(sign, bankAccount, offsetAccount);
}
function bankSideOf(amount, debitAccount, creditAccount, accrualType) {
    const out = accrualType ? !(0, exports.isIncoming)(accrualType) : amount < 0;
    return out ? creditAccount : debitAccount;
}
function grownTotal(type, amount, lines) {
    const sum = Math.round(lines.reduce((s, l) => s + Math.abs(l), 0) * 100) / 100;
    return sum > Math.abs(amount) ? accrualAmount(type, sum) : null;
}
exports.POSTS_WHERE = {
    OR: [{ accrualType: null }, { accrualType: { notIn: exports.RECORD_ONLY } }],
};
//# sourceMappingURL=accruals.util.js.map