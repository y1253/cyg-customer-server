"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MATCH_SCHEMA = exports.MATCH_SYSTEM = exports.MATCH_CANDIDATES = void 0;
exports.matchPrompt = matchPrompt;
exports.parseMatch = parseMatch;
exports.MATCH_CANDIDATES = 200;
const WORDS_PER_CANDIDATE = 300;
exports.MATCH_SYSTEM = `You keep a list of bug reports and feature requests customers sent to CYG Finance (a bookkeeping web app).
A new one arrived. Decide whether it asks for EXACTLY the same thing as one already on the list — the same broken behaviour, or the same new ability — even when the words differ or the language is another.
Not the same: a related but different problem, the same page but another button, a broader or narrower ask. When unsure, answer null.
Answer the id of the matching request, or null.`;
exports.MATCH_SCHEMA = {
    name: 'request_match',
    schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
            matchId: { type: ['integer', 'null'] },
            reason: { type: 'string' },
        },
        required: ['matchId', 'reason'],
    },
};
function clip(text, max) {
    const one = text.replace(/\s+/g, ' ').trim();
    return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}
function matchPrompt(type, incoming, candidates) {
    const kind = type === 'BUG' ? 'bug report' : 'feature request';
    return [
        `NEW ${kind.toUpperCase()}`,
        `Title: ${clip(incoming.summary, 200)}`,
        `Details: ${clip(incoming.request, 2_000)}`,
        '',
        `OPEN ${kind.toUpperCase()}S`,
        ...candidates.map((c) => `#${c.id} · ${clip(c.summary, 200)} · ${clip(c.request, WORDS_PER_CANDIDATE)}`),
    ].join('\n');
}
function parseMatch(raw, candidates) {
    let data;
    try {
        data = JSON.parse(raw);
    }
    catch {
        return null;
    }
    const id = data?.matchId;
    if (typeof id !== 'number' || !Number.isInteger(id))
        return null;
    return candidates.some((c) => c.id === id) ? id : null;
}
//# sourceMappingURL=request-match.util.js.map