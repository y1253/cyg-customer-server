"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.QUEUED_STATUSES = void 0;
exports.autoOrder = autoOrder;
exports.queueOrder = queueOrder;
function autoOrder(a, b) {
    const bugA = a.type === 'BUG' ? 0 : 1;
    const bugB = b.type === 'BUG' ? 0 : 1;
    if (bugA !== bugB)
        return bugA - bugB;
    if (a.people !== b.people)
        return b.people - a.people;
    const t = a.createdAt.getTime() - b.createdAt.getTime();
    if (t !== 0)
        return t;
    return a.id - b.id;
}
function queueOrder(rows) {
    const free = rows.filter((r) => r.pinnedPosition === null).sort(autoOrder);
    const pinned = rows
        .filter((r) => r.pinnedPosition !== null)
        .sort((a, b) => (a.pinnedPosition ?? 0) - (b.pinnedPosition ?? 0) || a.id - b.id);
    const slots = new Array(rows.length).fill(null);
    for (const p of pinned) {
        let i = Math.min(Math.max((p.pinnedPosition ?? 1) - 1, 0), rows.length - 1);
        let j = i;
        while (j < rows.length && slots[j] !== null)
            j++;
        if (j === rows.length) {
            j = i;
            while (j >= 0 && slots[j] !== null)
                j--;
        }
        i = j;
        slots[i] = p.id;
    }
    let next = 0;
    return slots.map((s) => (s !== null ? s : free[next++].id));
}
exports.QUEUED_STATUSES = ['OPEN', 'VIEWED', 'PLANNED'];
//# sourceMappingURL=request-queue.util.js.map