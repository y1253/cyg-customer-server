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

/**
 * 2026-12-13: a NEW request's shared text (`FeatureRequest.summary` / `request`) is written by
 * the AI as one GENERAL request — not the first asker's words — so the next person who asks
 * for the same thing in other words is matched to it. Each person's own words stay on their
 * `FeatureRequestCustomer.request`. Written once, when the request is created.
 */
export const GENERAL_SYSTEM = `You write the shared entry for a bug report or feature request that a person sent to CYG Finance (a bookkeeping web app). Several people may ask for the same thing in their own words; this entry stands for all of them.
Rewrite it as ONE general request for the product team: neutral, third person, in English — what goes wrong or what is wanted, and where in the app.
Leave out the person's name, their book / company / payee names, amounts, dates, greetings and filler. Never add details, causes or fixes they did not give.
summary: a short title, at most 12 words. request: one to four clear sentences.`;

export const GENERAL_SCHEMA = {
  name: 'request_general',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      summary: { type: 'string' },
      request: { type: 'string' },
    },
    required: ['summary', 'request'],
  },
} as const;

/** The user message: what the person wrote. */
export function generalPrompt(
  type: string,
  incoming: { summary: string; request: string },
): string {
  const kind = type === 'BUG' ? 'BUG REPORT' : 'FEATURE REQUEST';
  return [
    kind,
    `Title: ${clip(incoming.summary, 200)}`,
    `Details: ${clip(incoming.request, 2_000)}`,
  ].join('\n');
}

/** The AI's answer → the general title + text, or null (then the person's words are used). */
export function parseGeneral(
  raw: string,
): { summary: string; request: string } | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const v = data as { summary?: unknown; request?: unknown } | null;
  const summary = typeof v?.summary === 'string' ? v.summary.trim() : '';
  const request = typeof v?.request === 'string' ? v.request.trim() : '';
  return summary && request ? { summary, request } : null;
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
