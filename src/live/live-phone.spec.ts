import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { LivePhoneLine } from './live-phone';

class FakeSocket extends EventEmitter {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  send(t: string) {
    this.sent.push(JSON.parse(t) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

const frame = (ws: FakeSocket, msg: Record<string, unknown>) =>
  ws.emit('message', Buffer.from(JSON.stringify(msg)), false);

/** 2026-12-11: SignalWire's media stream of a live / recording call by phone. */
describe('LivePhoneLine', () => {
  it('hands over the token, relays the voice, plays the agent and stops once', () => {
    const ws = new FakeSocket();
    const line = new LivePhoneLine(ws as never);
    const start = jest.fn();
    const audio = jest.fn();
    const stop = jest.fn();
    line.onStart = start;
    line.onAudio = audio;
    line.onStop = stop;

    // Audio before `start` is not the call yet.
    frame(ws, { event: 'media', media: { payload: 'AAAA' } });
    expect(audio).not.toHaveBeenCalled();

    frame(ws, {
      event: 'start',
      start: {
        streamSid: 'MZ1',
        callSid: 'CA1',
        customParameters: { token: 'tok' },
      },
    });
    expect(start).toHaveBeenCalledWith('tok', 'CA1');
    expect(line.callSid).toBe('CA1');

    frame(ws, { event: 'media', media: { payload: '////', track: 'inbound' } });
    frame(ws, {
      event: 'media',
      media: { payload: '////', track: 'outbound' },
    });
    expect(audio).toHaveBeenCalledTimes(1);

    line.play('AAAA');
    line.clear();
    expect(ws.sent).toEqual([
      { event: 'media', streamSid: 'MZ1', media: { payload: 'AAAA' } },
      { event: 'clear', streamSid: 'MZ1' },
    ]);

    frame(ws, { event: 'stop' });
    line.close();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(line.open).toBe(false);
  });

  it('writes both sides as a WAV placed where the call starts in the video', async () => {
    const ws = new FakeSocket();
    const line = new LivePhoneLine(ws as never);
    frame(ws, { event: 'start', start: { streamSid: 'MZ1' } });
    // 3 samples of the customer, then 3 of the agent.
    frame(ws, {
      event: 'media',
      media: { payload: Buffer.from([1, 2, 3]).toString('base64') },
    });
    line.play(Buffer.from([7, 8, 9]).toString('base64'));
    const path = join(tmpdir(), `cyg-live-spec-${process.pid}.wav`);
    try {
      const audio = await line.writeWav(path, line.startedAt! - 2500);
      expect(audio).toEqual({ path, offsetSec: 2.5 });
      const wav = await fs.readFile(path);
      expect(wav.subarray(0, 4).toString()).toBe('RIFF');
      // Stereo μ-law: left = customer, right = agent, after the customer's 3 samples.
      const data = wav.subarray(46);
      expect([...data.subarray(0, 12)]).toEqual([
        1, 0xff, 2, 0xff, 3, 0xff, 0xff, 7, 0xff, 8, 0xff, 9,
      ]);
    } finally {
      await fs.rm(path, { force: true });
    }
  });

  it('writes nothing when no call was heard', async () => {
    const line = new LivePhoneLine(new FakeSocket() as never);
    await expect(line.writeWav('x.wav', Date.now())).resolves.toBeNull();
  });
});
