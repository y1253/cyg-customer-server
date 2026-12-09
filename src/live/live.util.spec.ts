import {
  audioArgs,
  callIdFromLocation,
  cleanFrame,
  cleanOptions,
  cleanPage,
  cleanPointer,
  clock,
  contextNote,
  guideHits,
  liveSessionConfig,
  LIVE_TOOLS,
  navigablePath,
  nextSteps,
  liveInstructions,
  parseSummary,
  parseTitle,
  parseTranscript,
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

  it('parses the summary and its request', () => {
    expect(
      parseSummary(
        '{"summary":" Showed the ledger. ","request":{"summary":"Bulk edit","request":"Edit many rows"}}',
      ),
    ).toEqual({
      summary: 'Showed the ledger.',
      request: { summary: 'Bulk edit', request: 'Edit many rows' },
    });
    expect(parseSummary('{"summary":"x","request":null}')?.request).toBeNull();
    expect(parseSummary('nope')).toBeNull();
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
    for (const t of LIVE_TOOLS)
      expect(t.description).not.toMatch(/Say what/);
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
    expect(args).toEqual(expect.arrayContaining(['-vn', '-ac', '1', '-ar', '16000']));
    expect(args[args.length - 1]).toBe('out.m4a');
  });

  it('puts what they typed first, then what they said', () => {
    expect(recordingRequestText('Save fails', '  it   spins ', 100)).toBe(
      'Save fails\n\nWhat they said: it spins',
    );
    expect(recordingRequestText('', 'it spins', 100)).toBe(
      'What they said: it spins',
    );
    expect(recordingRequestText('', '', 100)).toBe(
      'Screen recording — see the video.',
    );
    expect(recordingRequestText('abcdef', '', 3)).toBe('abc');
  });

  it('reads the title, or null', () => {
    expect(parseTitle('{"summary":" Save button spins "}')).toBe(
      'Save button spins',
    );
    expect(parseTitle('{"summary":""}')).toBeNull();
    expect(parseTitle('nope')).toBeNull();
  });
});
