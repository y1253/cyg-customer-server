/**
 * step8 (2026-12-10): is a new request the same bug / feature as one already open? The AI is
 * shown the open requests of the same type and picks one id, or none. Pure parts here.
 */
export interface MatchCandidate {
  id: number;
  summary: string;
  request: string;
}

/** Open requests compared per new one (newest first). */
export const MATCH_CANDIDATES = 200;
const WORDS_PER_CANDIDATE = 300;

export const MATCH_SYSTEM = `You keep a list of bug reports and feature requests customers sent to CYG Finance (a bookkeeping web app).
A new one arrived. Decide whether it asks for EXACTLY the same thing as one already on the list — the same broken behaviour, or the same new ability — even when the words differ or the language is another.
Not the same: a related but different problem, the same page but another button, a broader or narrower ask. When unsure, answer null.
Answer the id of the matching request, or null.`;

export const MATCH_SCHEMA = {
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
} as const;

function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** The user message: the new request, then the list. */
export function matchPrompt(
  type: string,
  incoming: { summary: string; request: string },
  candidates: MatchCandidate[],
): string {
  const kind = type === 'BUG' ? 'bug report' : 'feature request';
  return [
    `NEW ${kind.toUpperCase()}`,
    `Title: ${clip(incoming.summary, 200)}`,
    `Details: ${clip(incoming.request, 2_000)}`,
    '',
    `OPEN ${kind.toUpperCase()}S`,
    ...candidates.map(
      (c) =>
        `#${c.id} · ${clip(c.summary, 200)} · ${clip(c.request, WORDS_PER_CANDIDATE)}`,
    ),
  ].join('\n');
}

/** The AI's answer → an id from the list, or null (anything else is no match). */
export function parseMatch(raw: string, candidates: MatchCandidate[]): number | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const id = (data as { matchId?: unknown } | null)?.matchId;
  if (typeof id !== 'number' || !Number.isInteger(id)) return null;
  return candidates.some((c) => c.id === id) ? id : null;
}
