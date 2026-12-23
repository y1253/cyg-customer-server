"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.depositUpdatesOn = exports.DEPOSIT_UPDATES_HELD = void 0;
exports.depositProblem = depositProblem;
exports.depositUpdate = depositUpdate;
exports.DEPOSIT_UPDATES_HELD = 'Changes to deposits already in QuickBooks are on hold — change this one in QuickBooks.';
const depositUpdatesOn = () => process.env.QBO_DEPOSIT_UPDATES === 'on';
exports.depositUpdatesOn = depositUpdatesOn;
function depositProblem(live) {
    const lines = live.Line ?? [];
    const why = lines.some((l) => l.LinkedTxn?.length)
        ? 'it is linked to customer payments'
        : lines.some((l) => (l.Amount ?? 0) < 0)
            ? 'it has a line taken off its total (a fee)'
            : live.CashBack
                ? 'it has cash back'
                : lines.some((l) => l.DetailType && l.DetailType !== 'DepositLineDetail')
                    ? 'it has lines we cannot rebuild'
                    : null;
    return why
        ? `This deposit was not changed in QuickBooks because ${why} — change it there.`
        : null;
}
function depositUpdate(live, body) {
    const theirs = live.Line ?? [];
    const ours = body.Line ?? [];
    const Line = ours.map((l, i) => theirs[i]?.Id ? { ...l, Id: theirs[i].Id } : l);
    if (ours.length >= theirs.length)
        return { body: { ...body, Line }, full: false };
    const rest = { ...live };
    for (const k of ['MetaData', 'TotalAmt', 'TxnTaxDetail', 'domain', 'sparse'])
        delete rest[k];
    return { body: { ...rest, ...body, Line }, full: true };
}
//# sourceMappingURL=qbo-deposit.util.js.map