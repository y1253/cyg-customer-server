"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pieceVideoKey = exports.PIECE_MIN_SEC = exports.PIECE_PAD_SEC = exports.RECORDING_REQUESTS_SYSTEM = exports.RECORDING_REQUESTS_SCHEMA = exports.SESSION_SUMMARY_SYSTEM = exports.SESSION_SUMMARY_SCHEMA = void 0;
exports.parseWriteUp = parseWriteUp;
exports.sessionPieces = sessionPieces;
exports.pieceAroundFiling = pieceAroundFiling;
exports.pieceArgs = pieceArgs;
exports.timedLines = timedLines;
const REQUESTS_PROPERTY = {
    type: 'array',
    description: 'Every SEPARATE bug or feature the customer asked for, in the order asked — [] when there is none (a question answered, something that already exists). The same ask repeated is ONE item.',
    items: {
        type: 'object',
        properties: {
            filedId: {
                type: ['integer', 'null'],
                description: 'The id of the request the agent already filed for this ask (from FILED REQUESTS), else null.',
            },
            type: {
                type: 'string',
                enum: ['BUG', 'FEATURE'],
                description: 'BUG = something in the app is broken; FEATURE = something new they want.',
            },
            summary: { type: 'string', description: 'A short title, at most 12 words.' },
            request: {
                type: 'string',
                description: 'The request in clear sentences, in the language they spoke — what they want or what goes wrong, where in the app, the steps they took — only what they said.',
            },
            startSec: {
                type: 'number',
                description: 'When they start showing / explaining THIS ask (seconds, from the [mm:ss] times).',
            },
            endSec: {
                type: 'number',
                description: 'When they are done with it (seconds).',
            },
        },
        required: ['filedId', 'type', 'summary', 'request', 'startSec', 'endSec'],
        additionalProperties: false,
    },
};
exports.SESSION_SUMMARY_SCHEMA = {
    name: 'live_session_summary',
    schema: {
        type: 'object',
        properties: {
            summary: {
                type: 'string',
                description: 'A clear summary for the team: what the customer showed and asked, what the agent showed or answered, and how it ended. 2–6 short sentences.',
            },
            requests: REQUESTS_PROPERTY,
        },
        required: ['summary', 'requests'],
        additionalProperties: false,
    },
};
exports.SESSION_SUMMARY_SYSTEM = [
    'You summarise a recorded live-assistance session between a customer of CYG Finance (a bookkeeping web app) and its AI assistant, who could see the customer’s screen. Write for the staff who will watch the video. Be concrete: name the pages and buttons. Never add what is not in the transcript.',
    'Then list every separate bug or feature the customer asked for, each with the part of the video where they asked for it — the video will be cut into one piece per request. A request the agent already filed is listed with its filedId; list every filed one.',
].join('\n');
exports.RECORDING_REQUESTS_SCHEMA = {
    name: 'recording_requests',
    schema: {
        type: 'object',
        properties: { requests: REQUESTS_PROPERTY },
        required: ['requests'],
        additionalProperties: false,
    },
};
exports.RECORDING_REQUESTS_SYSTEM = [
    'A customer of CYG Finance (a bookkeeping web app) recorded their screen while explaining bugs they found or features they want. The transcript has the time of each phrase.',
    'Write each SEPARATE request for the team, as the customer would have written it themselves, with the part of the video where they explain it — the video will be cut into one piece per request. Most recordings hold ONE request; list several only when they clearly move on to a different problem or wish.',
    'Use only what they typed or said; never add details, causes or fixes of your own. Leave out filler, greetings and repetition. filedId is always null.',
].join('\n');
function parseWriteUp(raw, filedIds = []) {
    let v;
    try {
        v = JSON.parse(raw);
    }
    catch {
        return null;
    }
    if (!v || typeof v !== 'object')
        return null;
    const seen = new Set();
    const requests = [];
    for (const item of Array.isArray(v.requests) ? v.requests : []) {
        const r = item;
        const summary = typeof r.summary === 'string' ? r.summary.trim() : '';
        const request = typeof r.request === 'string' ? r.request.trim() : '';
        if (!summary && !request)
            continue;
        let filedId = typeof r.filedId === 'number' && filedIds.includes(r.filedId)
            ? r.filedId
            : null;
        if (filedId !== null && seen.has(filedId))
            filedId = null;
        if (filedId !== null)
            seen.add(filedId);
        const startSec = Number(r.startSec);
        const endSec = Number(r.endSec);
        requests.push({
            filedId,
            type: r.type === 'BUG' ? 'BUG' : 'FEATURE',
            summary,
            request,
            startSec: Number.isFinite(startSec) ? startSec : 0,
            endSec: Number.isFinite(endSec) ? endSec : 0,
        });
    }
    return {
        summary: typeof v.summary === 'string' ? v.summary.trim() : '',
        requests,
    };
}
exports.PIECE_PAD_SEC = 3;
exports.PIECE_MIN_SEC = 5;
function sessionPieces(segments, durationSec) {
    const whole = { start: 0, end: durationSec ?? 0, whole: true };
    if (segments.length <= 1 || !durationSec || durationSec <= 0)
        return segments.map(() => ({ ...whole }));
    return segments.map((s) => {
        if (!(s.endSec > s.startSec))
            return { ...whole };
        let start = Math.max(0, Math.floor(s.startSec - exports.PIECE_PAD_SEC));
        let end = Math.min(durationSec, Math.ceil(s.endSec + exports.PIECE_PAD_SEC));
        if (end - start < exports.PIECE_MIN_SEC) {
            end = Math.min(durationSec, start + exports.PIECE_MIN_SEC);
            start = Math.max(0, end - exports.PIECE_MIN_SEC);
        }
        if (start === 0 && end >= durationSec)
            return { ...whole };
        return { start, end, whole: false };
    });
}
function pieceAroundFiling(filedAtSec, durationSec) {
    const end = Math.min(durationSec ?? filedAtSec + 15, filedAtSec + 15);
    return { startSec: Math.max(0, filedAtSec - 120), endSec: end };
}
const pieceVideoKey = (customerId, sessionId, requestId) => `live/${customerId}/${sessionId}-r${requestId}.mp4`;
exports.pieceVideoKey = pieceVideoKey;
function pieceArgs(input, output, start, end) {
    return [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-ss',
        String(start),
        '-to',
        String(end),
        '-i',
        input,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '28',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-movflags',
        '+faststart',
        output,
    ];
}
function timedLines(segments) {
    return segments
        .map((s) => ({ t: Math.max(0, Math.round(s.start)), who: 'USER', text: s.text.trim() }))
        .filter((l) => l.text);
}
//# sourceMappingURL=session-requests.util.js.map