import { matchPrompt, parseMatch } from './request-match.util';

const candidates = [
  { id: 4, summary: 'Save button on the ledger does nothing', request: 'x' },
  { id: 9, summary: 'Export to Excel', request: 'y' },
];

describe('request matching (step8)', () => {
  it('takes an id from the list', () => {
    expect(parseMatch('{"matchId":4,"reason":"same"}', candidates)).toBe(4);
  });

  it('refuses an id that is not on the list, null and junk', () => {
    expect(parseMatch('{"matchId":5,"reason":""}', candidates)).toBeNull();
    expect(parseMatch('{"matchId":null,"reason":""}', candidates)).toBeNull();
    expect(parseMatch('{"matchId":"4"}', candidates)).toBeNull();
    expect(parseMatch('not json', candidates)).toBeNull();
  });

  it('lists every candidate with its id', () => {
    const p = matchPrompt('BUG', { summary: 'Save broken', request: 'r' }, candidates);
    expect(p).toContain('NEW BUG REPORT');
    expect(p).toContain('#4 · Save button on the ledger does nothing');
    expect(p).toContain('#9 · Export to Excel');
  });
});
