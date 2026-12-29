"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REQUEST_CONTACT_METHODS = exports.TYPED_WINDOW_MS = exports.FEATURE_COMMENT_SUBJECT = exports.FEATURE_CHAT_SUBJECT = exports.MESSAGE_STATUSES = exports.REQUEST_MAX = exports.SUMMARY_MAX = exports.DEDUPE_MS = exports.INCOMPLETE_STATUSES = exports.FEATURE_TYPES = exports.FEATURE_STATUSES = void 0;
exports.cleanType = cleanType;
exports.cleanSummary = cleanSummary;
exports.requestLink = requestLink;
exports.featureStatusText = featureStatusText;
exports.featureCommentText = featureCommentText;
exports.featureChatText = featureChatText;
exports.featureStatusSubject = featureStatusSubject;
exports.requestsPerDay = requestsPerDay;
exports.mayAddRequest = mayAddRequest;
exports.defaultContactMethod = defaultContactMethod;
exports.statusTargets = statusTargets;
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
function requestLink(base, requestId) {
    return `${base.replace(/\/+$/, '')}/dashboard/building-together?request=${requestId}&chat=1`;
}
function quoted(comments) {
    return comments.map((c) => `"${c.trim().replace(/\s+/g, ' ')}"`).join(' ');
}
function featureStatusText(status, summary, note, more = {}) {
    const extra = note?.trim();
    const comments = (more.comments ?? []).filter((c) => c.trim());
    const tail = (extra ? ` From the team: ${extra}` : '') +
        (comments.length ? ` Message from the team: ${quoted(comments)}` : '') +
        (more.link ? ` Reply or see it here: ${more.link}` : '');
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
function featureCommentText(summary, comments, link) {
    return (`CYG Finance: our team wrote about your request — ${summary}: ${quoted(comments)}` +
        (link ? ` Reply or see it here: ${link}` : ''));
}
function featureChatText(summary, texts, link) {
    return (`CYG Finance: a message from our team about your request — ${summary}: ${quoted(texts)}` +
        (link ? ` Reply here: ${link}` : ''));
}
exports.FEATURE_CHAT_SUBJECT = 'A message from our team — reply on your request';
exports.FEATURE_COMMENT_SUBJECT = 'A message from our team about your request';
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
function requestsPerDay() {
    const n = Number(process.env.REQUESTS_PER_DAY);
    return Number.isFinite(n) && n > 0 ? n : 10_000;
}
exports.TYPED_WINDOW_MS = 24 * 60 * 60_000;
async function mayAddRequest(prisma, customerId, now = new Date()) {
    const recent = await prisma.featureRequestCustomer.count({
        where: {
            customerId,
            channel: { in: ['FORM', 'RECORD'] },
            createdAt: { gte: new Date(now.getTime() - exports.TYPED_WINDOW_MS) },
        },
    });
    return recent < requestsPerDay();
}
exports.REQUEST_CONTACT_METHODS = ['CALL', 'SMS', 'EMAIL'];
function defaultContactMethod(preferredContact) {
    if (preferredContact === 'CALL')
        return 'CALL';
    if (preferredContact === 'SMS' || preferredContact === 'WHATSAPP')
        return 'SMS';
    return 'EMAIL';
}
function statusTargets(method, contact, can, origin) {
    const call = can.call && contact.phone
        ? [{ channel: 'CALL', to: contact.phone }]
        : [];
    const sms = can.sms && contact.phone
        ? [{ channel: 'SMS', to: contact.phone }]
        : [];
    const email = contact.email
        ? [{ channel: 'EMAIL', to: contact.email }]
        : [];
    const order = method === 'CALL'
        ? [...call, ...sms, ...email]
        : method === 'SMS'
            ? [...sms, ...email]
            : [...email, ...sms];
    if (order.length)
        return order;
    if (origin.channel === 'SMS' && origin.peer && can.sms)
        return [{ channel: 'SMS', to: origin.peer }];
    return [];
}
//# sourceMappingURL=feature-requests.store.js.map