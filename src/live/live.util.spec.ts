import {
  audioArgs,
  callIdFromLocation,
  cleanFrame,
  cleanOptions,
  cleanPage,
  cleanPointer,
  clock,
  contextNote,
  ffmpegArgs,
  guideHits,
  liveSessionConfig,
  LIVE_TOOLS,
  navigablePath,
  nextSteps,
  liveInstructions,
  parseTranscript,
  recordingCallLaml,
  recordingRequestText,
  transcriptForSummary,
  transcriptText,
} from './live.util';

describe('live.util', () => {
  it('reads the call id from OpenAI’s Location header', () => {
    expect(callIdFromLocation('/v1/realtime/calls/rtc_u1_9c65')).toBe(
      'rtc_u1_9c65',
    );
    expect(callIdFromLocation(null)).toBeNull();
    expect(callIdFromLocation('/v1/realtime/calls/')).toBe('calls');
  });

  it('keeps the transcript as JSON lines and skips torn ones', () => {
    const lines = [
      { t: 3, who: 'USER' as const, text: 'Where is the split button?' },
      { t: 5, who: 'AGENT' as const, text: 'Right here.' },
    ];
    const raw = transcriptText(lines);
    expect(parseTranscript(`${raw}\n{"t":`)).toEqual(lines);
    expect(transcriptForSummary(lines)).toBe(
      '[00:03] Customer: Where is the split button?\n[00:05] Agent: Right here.',
    );
    expect(clock(125)).toBe('02:05');
  });

  it('cleans what the browser sends', () => {
    expect(
      cleanPointer({ x: 1.4, y: -1, target: '  button  “Save” ' }),
    ).toEqual({
      x: 1,
      y: 0,
      target: 'button “Save”',
    });
    expect(cleanPointer({ x: 'a', y: 0 })).toBeNull();
    const page = cleanPage({
      path: '/dashboard/bookkeeping/ledger',
      title: 'Ledger',
      elements: [
        { id: 'e1', role: 'button', text: ' Split ' },
        { id: 'x"; drop', role: 'button', text: 'bad id' },
      ],
    });
    expect(page?.elements).toEqual([
      { id: 'e1', role: 'button', text: 'Split' },
    ]);
    expect(cleanFrame('data:image/jpeg;base64,QUJD')).toBe(
      'data:image/jpeg;base64,QUJD',
    );
    expect(cleanFrame('<script>')).toBeNull();
  });

  it('says where the customer is and what they point at', () => {
    const note = contextNote(
      { path: '/dashboard/bookkeeping/names', title: 'Names', elements: [] },
      { x: 0.5, y: 0.25, target: 'button “Add name”' },
    );
    expect(note).toContain('/dashboard/bookkeeping/names');
    expect(note).toContain(
      'button “Add name” (50% from the left, 25% from the top)',
    );
    expect(contextNote(null, null)).toBe('');
  });

  it('only navigates inside the dashboard', () => {
    expect(navigablePath('/dashboard/bookkeeping/ledger')).toBe(
      '/dashboard/bookkeeping/ledger',
    );
    expect(navigablePath('/dashboard/bookkeeping?book=3')).toBe(
      '/dashboard/bookkeeping?book=3',
    );
    expect(navigablePath('https://evil.example/dashboard')).toBeNull();
    expect(navigablePath('/login')).toBeNull();
    expect(navigablePath('/dashboard/../login')).toBeNull();
  });

  it('finds the guide paragraphs that match a question', () => {
    const guide =
      'Intro line.\n\nSplit rules cut a transaction.\n\nThe ledger shows rows.';
    expect(guideHits(guide, 'split rule')).toBe(
      'Split rules cut a transaction.',
    );
    expect(guideHits(guide, 'a')).toBe('');
  });

  it('builds a WebRTC session that waits for the server to answer', () => {
    const s = liveSessionConfig({
      model: 'gpt-realtime',
      instructions: 'hi',
      voice: 'marin',
      tools: LIVE_TOOLS,
    });
    expect(s.audio.input.turn_detection.create_response).toBe(false);
    expect(s.tools.map((t) => t.name)).toContain('see_screen');
    expect(JSON.stringify(s)).not.toContain('pcmu');
  });

});

describe('nextSteps', () => {
  const none = {
    statements: 3,
    uploaded: 0,
    reading: 0,
    withProblems: 0,
    unnamedRows: 0,
    uncategorizedRows: 0,
    filesWaiting: 0,
    banksToSignIn: 0,
  };

  it('puts Generate before the problems and the names', () => {
    const steps = nextSteps({
      ...none,
      uploaded: 2,
      withProblems: 1,
      unnamedRows: 5,
    });
    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain('Generate');
    expect(steps[1]).toContain('Problems');
    expect(steps[2]).toContain('Unclarified name');
  });

  it('says when nothing is waiting, and when there are no statements yet', () => {
    expect(nextSteps(none)[0]).toContain('Nothing is waiting');
    expect(nextSteps({ ...none, statements: 0 })[0]).toContain(
      'No statements yet',
    );
  });
});

describe('liveInstructions', () => {
  it('clicks without asking and checks the book before "what next"', () => {
    const text = liveInstructions({
      customerName: 'Chaim',
      language: 'English',
      bookName: null,
    });
    expect(text).toContain('without asking');
    expect(text).toContain('book_status');
    expect(text).toContain('only FILTER');
    expect(text).not.toContain('must agree');
  });
});

describe('part 3 — act, then check', () => {
  const text = liveInstructions({
    customerName: 'Chaim',
    language: 'English',
    bookName: null,
  });

  it('acts without announcing and checks before saying it is saved', () => {
    expect(text).toContain("ACT, DON'T ANNOUNCE");
    expect(text).not.toContain('Say what you are clicking');
    expect(text).not.toContain('Say what you are doing');
    expect(text).toContain('Never say "saved"');
    for (const t of LIVE_TOOLS) expect(t.description).not.toMatch(/Say what/);
  });

  it('asks for the label with every element id', () => {
    for (const name of ['point_at', 'highlight', 'click', 'type_text']) {
      const tool = LIVE_TOOLS.find((t) => t.name === name);
      const params = tool?.parameters as { required: string[] };
      expect(params.required).toEqual(
        expect.arrayContaining(['elementId', 'label']),
      );
    }
  });

  it('lists the options a pick field shows', () => {
    expect(
      cleanOptions([
        { id: 'e40', text: '  Travel  expenses ' },
        { id: 'bad', text: 'x' },
        null,
      ]),
    ).toBe('e40: “Travel expenses”');
    expect(cleanOptions([])).toBeNull();
    expect(cleanOptions('nope')).toBeNull();
  });
});

describe('screen recordings (2026-12-09)', () => {
  it('extracts mono 16 kHz audio for the transcription', () => {
    const args = audioArgs('in.webm', 'out.m4a');
    expect(args).toEqual(
      expect.arrayContaining(['-vn', '-ac', '1', '-ar', '16000']),
    );
    expect(args[args.length - 1]).toBe('out.m4a');
  });

  it('falls back to what they typed, never the transcript', () => {
    expect(recordingRequestText(' Save fails ', 100)).toBe('Save fails');
    expect(recordingRequestText('', 100)).toBe('Screen recording');
    expect(recordingRequestText('abcdef', 3)).toBe('abc');
  });

});

/** 2026-12-11: live assistance / screen recording with the voice on a phone call. */
describe('live.util by phone', () => {
  it('asks Realtime for μ-law both ways only for a phone call', () => {
    const base = { model: 'm', instructions: 'i', voice: 'marin', tools: [] };
    const web = liveSessionConfig(base);
    expect(web.audio.input).not.toHaveProperty('format');
    const phone = liveSessionConfig({ ...base, phone: true });
    expect(phone.audio.input).toMatchObject({ format: { type: 'audio/pcmu' } });
    expect(phone.audio.output).toEqual({
      format: { type: 'audio/pcmu' },
      voice: 'marin',
    });
  });

  it('muxes the call’s WAV in place of the webm’s voice, shifted to where it starts', () => {
    expect(ffmpegArgs('a.webm', 'a.mp4')).not.toContain('-itsoffset');
    const args = ffmpegArgs('a.webm', 'a.mp4', {
      path: 'a.wav',
      offsetSec: 1.25,
    });
    expect(args.join(' ')).toContain(
      '-i a.webm -itsoffset 1.250 -i a.wav -map 0:v:0 -map 1:a:0 -af pan=mono|c0=c0+c1',
    );
    expect(args[args.length - 1]).toBe('a.mp4');
  });

  it('a recording’s call says it started (in their language), then streams with the token', () => {
    const fr = recordingCallLaml('wss://x/api/live/phone', 't&1', 'fr');
    expect(fr).toMatch(
      /^<\?xml[^>]*\?><Response><Say language="fr-CA">L'enregistrement/,
    );
    expect(fr).toContain(
      '<Stream url="wss://x/api/live/phone"><Parameter name="token" value="t&amp;1"/>',
    );
    expect(recordingCallLaml('u', 't', 'de')).toContain(
      'language="en-US">Recording started.',
    );
  });

  it('tells the agent it is on a phone call', () => {
    const text = liveInstructions({
      customerName: 'Dana',
      language: 'English',
      bookName: null,
      phone: true,
    });
    expect(text).toContain('ON A PHONE CALL');
  });
});
