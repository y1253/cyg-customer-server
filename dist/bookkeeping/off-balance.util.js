"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setAsideOffBalance = setAsideOffBalance;
function setAsideOffBalance(pages) {
    const setAside = [];
    const out = pages.map((p) => {
        const keep = p.transactions.filter((t) => {
            if (t.outsideBalance !== true)
                return true;
            setAside.push(t);
            return false;
        });
        return keep.length === p.transactions.length
            ? p
            : { ...p, transactions: keep };
    });
    return { pages: out, setAside };
}
//# sourceMappingURL=off-balance.util.js.map