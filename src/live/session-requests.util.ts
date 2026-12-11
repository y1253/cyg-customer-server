/**
 * step8 (2026-12-10): the requests in ONE live session / screen recording, each with the part
 * of the video where the customer asked for it — so a session holding three asks becomes three
 * video pieces, each linked to its request. Pure + spec.
 */
import type { FeatureType } from '../feature-requests/feature-requests.store';

export interface SessionRequest {
  /** A request the live agent already filed in this session (its id), or null = a new one. */
  filedId: number | null;
  type: FeatureType;
  summary: string;
  request: string;
  /** Seconds from the start of the video. */
  startSec: number;
  endSec: number;
}

/** What the summary / write-up model returns. */
export interface SessionWriteUp {
  /** Live assistance only: a summary of the whole session for staff ('' for a recording). */
  summary: string;
  requests: SessionRequest[];
}

const REQUESTS_PROPERTY = {
  type: 'array',
  description:
    'Every SEPARATE bug or feature the customer asked for, in the order asked — [] when there is none (a question answered, something that already exists). The same ask repeated is ONE item.',
  items: {
    type: 'object',
    properties: {
      filedId: {
        type: ['integer', 'null'],
        description:
          'The id of the request the agent already filed for this ask (from FILED REQUESTS), else null.',
      },
      type: {
        type: 'string',
        enum: ['BUG', 'FEATURE'],
        description:
          'BUG = something in the app is broken; FEATURE = something new they want.',
      },
      summary: { type: 'string', description: 'A short title, at most 12 words.' },
      request: {
        type: 'string',
        description:
          'The request in clear sentences, in the language they spoke — what they want or what goes wrong, where in the app, the steps they took — only what they said.',
      },
      startSec: {
        type: 'number',
        description:
          'When they start showing / explaining THIS ask (seconds, from the [mm:ss] times).',
      },
      endSec: {
        type: 'number',
        description: 'When they are done with it (seconds).',
      },
    },
    required: ['filedId', 'type', 'summary', 'request', 'startSec', 'endSec'],
    additionalProperties: false,
  },
} as const;

/** Live assistance: the staff summary and the requests. */
export const SESSION_SUMMARY_SCHEMA = {
  name: 'live_session_summary',
  schema: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description:
          'A clear summary for the team: what the customer showed and asked, what the agent showed or answered, and how it ended. 2–6 short sentences.',
      },
      requests: REQUESTS_PROPERTY,
    },
    required: ['summary', 'requests'],
    additionalProperties: false,
  },
} as const;

export const SESSION_SUMMARY_SYSTEM = [
  'You summarise a recorded live-assistance session between a customer of CYG Finance (a bookkeeping web app) and its AI assistant, who could see the customer’s screen. Write for the staff who will watch the video. Be concrete: name the pages and buttons. Never add what is not in the transcript.',
  'Then list every separate bug or feature the customer asked for, each with the part of the video where they asked for it — the video will be cut into one piece per request. A request the agent already filed is listed with its filedId; list every filed one.',
].join('\n');

/** A screen recording (no AI on the call): the requests only. */
export const RECORDING_REQUESTS_SCHEMA = {
  name: 'recording_requests',
  schema: {
    type: 'object',
    properties: { requests: REQUESTS_PROPERTY },
    required: ['requests'],
    additionalProperties: false,
  },
} as const;

export const RECORDING_REQUESTS_SYSTEM = [
  'A customer of CYG Finance (a bookkeeping web app) recorded their screen while explaining bugs they found or features they want. The transcript has the time of each phrase.',
  'Write each SEPARATE request for the team, as the customer would have written it themselves, with the part of the video where they explain it — the video will be cut into one piece per request. Most recordings hold ONE request; list several only when they clearly move on to a different problem or wish.',
  'Use only what they typed or said; never add details, causes or fixes of your own. Leave out filler, greetings and repetition. filedId is always null.',
].join('\n');

/** The model's answer → the write-up (bad items dropped), or null. */
export function parseWriteUp(
  raw: string,
  filedIds: readonly number[] = [],
): SessionWriteUp | null {
  let v: { summary?: unknown; requests?: unknown };
  try {
    v = JSON.parse(raw) as typeof v;
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const seen = new Set<number>();
  const requests: SessionRequest[] = [];
  for (const item of Array.isArray(v.requests) ? v.requests : []) {
    const r = item as Record<string, unknown>;
    const summary = typeof r.summary === 'string' ? r.summary.trim() : '';
    const request = typeof r.request === 'string' ? r.request.trim() : '';
    if (!summary && !request) continue;
    let filedId =
      typeof r.filedId === 'number' && filedIds.includes(r.filedId)
        ? r.filedId
        : null;
    // One piece per filed request: a second item naming it is a new ask.
    if (filedId !== null && seen.has(filedId)) filedId = null;
    if (filedId !== null) seen.add(filedId);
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

/** Seconds added before and after each piece, and the shortest piece. */
export const PIECE_PAD_SEC = 3;
export const PIECE_MIN_SEC = 5;

export interface Piece {
  start: number;
  end: number;
  /** The whole video: no cut, the piece IS the session's video. */
  whole: boolean;
}

/**
 * Where to cut. One request (or an unknown length) = the whole video. Otherwise each piece is
 * padded, kept inside the video, and at least `PIECE_MIN_SEC` long; a piece the model put
 * nowhere sensible (end before start) becomes the whole video.
 */
export function sessionPieces(
  segments: ReadonlyArray<{ startSec: number; endSec: number }>,
  durationSec: number | null,
): Piece[] {
  const whole: Piece = { start: 0, end: durationSec ?? 0, whole: true };
  if (segments.length <= 1 || !durationSec || durationSec <= 0)
    return segments.map(() => ({ ...whole }));
  return segments.map((s) => {
    if (!(s.endSec > s.startSec)) return { ...whole };
    let start = Math.max(0, Math.floor(s.startSec - PIECE_PAD_SEC));
    let end = Math.min(durationSec, Math.ceil(s.endSec + PIECE_PAD_SEC));
    if (end - start < PIECE_MIN_SEC) {
      end = Math.min(durationSec, start + PIECE_MIN_SEC);
      start = Math.max(0, end - PIECE_MIN_SEC);
    }
    if (start === 0 && end >= durationSec) return { ...whole };
    return { start, end, whole: false };
  });
}

/** A piece filed by the live agent that the summary did not place: the two minutes before. */
export function pieceAroundFiling(
  filedAtSec: number,
  durationSec: number | null,
): { startSec: number; endSec: number } {
  const end = Math.min(durationSec ?? filedAtSec + 15, filedAtSec + 15);
  return { startSec: Math.max(0, filedAtSec - 120), endSec: end };
}

/** R2 key of one request's piece of a session. */
export const pieceVideoKey = (
  customerId: number,
  sessionId: number,
  requestId: number,
) => `live/${customerId}/${sessionId}-r${requestId}.mp4`;

/** ffmpeg: one piece of the session's mp4, re-encoded so the cut is exact. */
export function pieceArgs(
  input: string,
  output: string,
  start: number,
  end: number,
): string[] {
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

/** A timed transcription → transcript lines (one per phrase). */
export function timedLines(
  segments: ReadonlyArray<{ start: number; text: string }>,
): Array<{ t: number; who: 'USER'; text: string }> {
  return segments
    .map((s) => ({ t: Math.max(0, Math.round(s.start)), who: 'USER' as const, text: s.text.trim() }))
    .filter((l) => l.text);
}
