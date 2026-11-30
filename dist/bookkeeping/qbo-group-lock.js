"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EMPLOYEES_GROUP = void 0;
exports.groupForQboType = groupForQboType;
exports.qboGroupLock = qboGroupLock;
exports.refuseQboGroupChange = refuseQboGroupChange;
const common_1 = require("@nestjs/common");
const qbo_push_state_1 = require("../quickbooks-sync/qbo-push-state");
const qbo_mapping_util_1 = require("../quickbooks-sync/qbo-mapping.util");
const scope_1 = require("./scope");
exports.EMPLOYEES_GROUP = 'Employees';
async function groupForQboType(prisma, scope, type) {
    if (type !== 'Employee')
        return (0, qbo_mapping_util_1.qboGroupOf)(type, '');
    const found = await prisma.customerNameGroup.findFirst({
        where: { ...(0, scope_1.scopeWhere)(scope), deletedAt: null, name: exports.EMPLOYEES_GROUP },
        select: { id: true },
    });
    if (found)
        return `g${found.id}`;
    const all = await prisma.customerNameGroup.findMany({
        where: { ...(0, scope_1.scopeWhere)(scope), deletedAt: null },
        select: { sortOrder: true },
    });
    const made = await prisma.customerNameGroup.create({
        data: {
            ...(0, scope_1.scopeWhere)(scope),
            name: exports.EMPLOYEES_GROUP,
            sortOrder: all.reduce((n, g) => Math.max(n, g.sortOrder + 1), 0),
        },
    });
    return `g${made.id}`;
}
async function qboGroupLock(prisma, scope, target) {
    if ((await (0, qbo_push_state_1.qboPushState)(prisma, scope.companyId)) === 'OFF')
        return null;
    if ('subNameId' in target) {
        const sub = await prisma.subName.findFirst({
            where: { id: target.subNameId, bookId: scope.bookId },
            select: { qboType: true, nameId: true },
        });
        if (!sub)
            return null;
        if (sub.qboType)
            return sub.qboType;
        const parent = await prisma.ledgerName.findFirst({
            where: { id: sub.nameId },
            select: { qboType: true },
        });
        return parent?.qboType ?? null;
    }
    const row = await prisma.ledgerName.findFirst({
        where: { ...(0, scope_1.scopeWhere)(scope), name: target.name },
        select: { qboType: true },
    });
    return row?.qboType ?? null;
}
async function refuseQboGroupChange(prisma, scope, target, current, wanted) {
    if ((current ?? null) === (wanted ?? null))
        return;
    const type = await qboGroupLock(prisma, scope, target);
    if (type)
        throw new common_1.BadRequestException(`Its group comes from QuickBooks (${type}) and can't be changed here.`);
}
//# sourceMappingURL=qbo-group-lock.js.map