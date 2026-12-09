/**
 * 2026-12-09: the one `Range: bytes=a-b` a video player sends, for an object of `size`
 * bytes. null = no range (send it all); 'invalid' = 416. Suffix ranges (`bytes=-500`) are
 * the last N bytes; an end past the object is cut to it. Several ranges are not served.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2]) || size <= 0) return 'invalid';
  if (!m[1]) {
    const n = Number(m[2]);
    if (!n) return 'invalid';
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || end < start) return 'invalid';
  return { start, end };
}
