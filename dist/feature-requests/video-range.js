"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseRange = parseRange;
function parseRange(header, size) {
    if (!header)
        return null;
    const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!m || (!m[1] && !m[2]) || size <= 0)
        return 'invalid';
    if (!m[1]) {
        const n = Number(m[2]);
        if (!n)
            return 'invalid';
        return { start: Math.max(0, size - n), end: size - 1 };
    }
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || end < start)
        return 'invalid';
    return { start, end };
}
//# sourceMappingURL=video-range.js.map