"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TYPED_WINDOW_MS = exports.TYPED_PER_DAY = exports.MESSAGE_STATUSES = exports.REQUEST_MAX = exports.SUMMARY_MAX = exports.DEDUPE_MS = exports.INCOMPLETE_STATUSES = exports.FEATURE_TYPES = exports.FEATURE_STATUSES = void 0;
exports.cleanType = cleanType;
exports.cleanSummary = cleanSummary;
exports.featureStatusText = featureStatusText;
exports.featureStatusSubject = featureStatusSubject;
exports.mayAddRequest = mayAddRequest;
exports.statusTarget = statusTarget;
exports.FEATURE_STATUSES = [
    'OPEN',
    'VIEWED',
    'PLANNED',
    'DONE',
    'DECLINED',
];
exports.FEATURE_TYPES = ['BUG', 'FEATURE'];
function cleanType(raw) {
    return raw === 'BUG' ? 'BUG' : 'FEATURE';
}
exports.INCOMPLETE_STATUSES = [
    'OPEN',
    'VIEWED',
    'PLANNED',
];
exports.DEDUPE_MS = 10 * 60_000;
exports.SUMMARY_MAX = 200;
exports.REQUEST_MAX = 4_000;
function cleanSummary(raw) {
    const one = raw.replace(/\s+/g, ' ').trim();
    return one.length > exports.SUMMARY_MAX ? `${one.slice(0, exports.SUMMARY_MAX - 1)}…` : one;
}
exports.MESSAGE_STATUSES = [
    'VIEWED',
    'PLANNED',
    'DONE',
    'DECLINED',
];
function featureStatusText(status, summary, note) {
    const extra = note?.trim();
    const tail = extra ? ` ${extra}` : '';
    switch (status) {
        case 'VIEWED':
            return `CYG Finance: our team has seen your request — ${summary}. We'll let you know when it moves forward.${tail}`;
        case 'PLANNED':
            return `CYG Finance: your request is planned — ${summary}. We'll tell you when it is available.${tail}`;
        case 'DECLINED':
            return `CYG Finance: we won't be building your request for now — ${summary}.${tail}`;
        default:
            return `Good news from CYG Finance — what you asked for is now available: ${summary}.${tail}`;
    }
}
function featureStatusSubject(status) {
    switch (status) {
        case 'VIEWED':
            return 'We have seen your request';
        case 'PLANNED':
            return 'Your request is planned';
        case 'DECLINED':
            return 'An update on your request';
        default:
            return 'What you asked for is now available';
    }
}
exports.TYPED_PER_DAY = 10;
exports.TYPED_WINDOW_MS = 24 * 60 * 60_000;
async function mayAddRequest(prisma, customerId, now = new Date()) {
    const recent = await prisma.featureRequestCustomer.count({
        where: {
            customerId,
            channel: { in: ['FORM', 'RECORD'] },
            createdAt: { gte: new Date(now.getTime() - exports.TYPED_WINDOW_MS) },
        },
    });
    return recent < exports.TYPED_PER_DAY;
}
function statusTarget(origin, smsConfigured, preferred) {
    if ((preferred.channel === 'SMS' || preferred.channel === 'EMAIL') &&
        preferred.to)
        return { channel: preferred.channel, to: preferred.to };
    if (origin.channel === 'SMS' && origin.peer && smsConfigured)
        return { channel: 'SMS', to: origin.peer };
    return null;
}
//# sourceMappingURL=feature-requests.store.js.map