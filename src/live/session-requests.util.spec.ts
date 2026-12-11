import {
  parseWriteUp,
  pieceAroundFiling,
  pieceArgs,
  sessionPieces,
  timedLines,
} from './session-requests.util';

describe('session requests (step8)', () => {
  it('reads every request, keeps known filed ids only and once', () => {
    const raw = JSON.stringify({
      summary: 'They showed two things.',
      requests: [
        { filedId: 7, type: 'BUG', summary: 'Save broken', request: 'r1', startSec: 10, endSec: 40 },
        { filedId: 7, type: 'FEATURE', summary: 'Export', request: 'r2', startSec: 50, endSec: 80 },
        { filedId: 99, type: 'X', summary: 'Dark mode', request: 'r3', startSec: 'a', endSec: 90 },
        { filedId: null, type: 'BUG', summary: '', request: '', startSec: 0, endSec: 1 },
      ],
    });
    const w = parseWriteUp(raw, [7]);
    expect(w?.summary).toBe('They showed two things.');
    expect(w?.requests.map((r) => [r.filedId, r.type, r.summary])).toEqual([
      [7, 'BUG', 'Save broken'],
      [null, 'FEATURE', 'Export'],
      [null, 'FEATURE', 'Dark mode'],
    ]);
    expect(w?.requests[2].startSec).toBe(0);
    expect(parseWriteUp('nope')).toBeNull();
    expect(parseWriteUp('{"requests":[]}')?.requests).toEqual([]);
  });

  it('one request is the whole video', () => {
    expect(sessionPieces([{ startSec: 5, endSec: 9 }], 120)).toEqual([
      { start: 0, end: 120, whole: true },
    ]);
  });

  it('several requests: padded, inside the video, at least 5 s', () => {
    expect(
      sessionPieces(
        [
          { startSec: 1, endSec: 30 },
          { startSec: 60, endSec: 61 },
          { startSec: 100, endSec: 130 },
        ],
        120,
      ),
    ).toEqual([
      { start: 0, end: 33, whole: false },
      { start: 57, end: 64, whole: false },
      { start: 97, end: 120, whole: false },
    ]);
  });

  it('a nonsense segment or an unknown length falls back to the whole video', () => {
    expect(
      sessionPieces(
        [
          { startSec: 50, endSec: 20 },
          { startSec: 0, endSec: 10 },
        ],
        100,
      )[0],
    ).toEqual({ start: 0, end: 100, whole: true });
    expect(
      sessionPieces(
        [
          { startSec: 1, endSec: 2 },
          { startSec: 3, endSec: 4 },
        ],
        null,
      ).every((p) => p.whole),
    ).toBe(true);
  });

  it('a filed request the summary missed gets the two minutes before it', () => {
    expect(pieceAroundFiling(300, 600)).toEqual({ startSec: 180, endSec: 315 });
    expect(pieceAroundFiling(30, 40)).toEqual({ startSec: 0, endSec: 40 });
  });

  it('cuts with an exact re-encode and turns segments into lines', () => {
    const a = pieceArgs('in.mp4', 'out.mp4', 12, 40);
    expect(a.slice(a.indexOf('-ss'), a.indexOf('-ss') + 4)).toEqual(['-ss', '12', '-to', '40']);
    expect(a).toContain('libx264');
    expect(timedLines([{ start: 3.6, text: ' hi ' }, { start: 9, text: ' ' }])).toEqual([
      { t: 4, who: 'USER', text: 'hi' },
    ]);
  });
});
