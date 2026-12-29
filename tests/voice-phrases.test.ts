import { describe, expect, it } from 'vitest';
import { piecesOf, runsOf } from '../src/shared/voice-glyphs.js';
import { FRAME, PhraseCutter, PHRASE_RATE } from '../src/shared/voice-phrases.js';

/** Phrases while you talk (BLG-160): cut at pauses, so each is written down while you keep talking. */
const sec = (s: number) => Math.round(s * PHRASE_RATE);
/** "Speech": a 200 Hz tone that rises and falls four times a second (syllables), over a little room noise. */
const talk = (s: number, level = 0.15) =>
  Float32Array.from({ length: sec(s) }, (_, i) => level * (0.55 + 0.45 * Math.sin((2 * Math.PI * 4 * i) / PHRASE_RATE)) * Math.sin((2 * Math.PI * 200 * i) / PHRASE_RATE) + (Math.random() - 0.5) * 0.004);
const quiet = (s: number, noise = 0.004) => Float32Array.from({ length: sec(s) }, () => (Math.random() - 0.5) * noise);
const feed = (c: PhraseCutter, ...parts: Float32Array[]) => parts.flatMap((p) => c.push(p));

describe('cutting phrases at pauses', () => {
  it('cuts after three seconds of quiet that follow enough speech, a breath after the words', () => {
    const c = new PhraseCutter();
    const cuts = feed(c, quiet(0.3), talk(1.5), quiet(3.4));
    expect(cuts).toHaveLength(1);
    const [cut] = cuts;
    expect(cut!.start).toBe(0);
    // It ends just after the talking (a breath of quiet), not in it and not long after.
    expect(cut!.end).toBeGreaterThan(sec(1.8));
    expect(cut!.end).toBeLessThan(sec(2.4));
    expect(cut!.speechMs).toBeGreaterThan(1300);
  });

  it('gives what is left when you stop, unless it is only quiet', () => {
    const c = new PhraseCutter();
    feed(c, talk(1), quiet(0.2));
    const last = c.end();
    expect(last).toMatchObject({ start: 0 });
    expect(last!.end).toBeGreaterThanOrEqual(sec(1.2) - FRAME);
    const silent = new PhraseCutter();
    feed(silent, quiet(1));
    expect(silent.end()).toBeUndefined();
  });
});

it('draws letters at rest as one plain text, and only words that still move letter by letter', () => {
  const letters = piecesOf('a well-known 好的 end').map((text, id) => ({ id, text }));
  const drawn = (rests: (id: number) => boolean): string[] => runsOf(letters, (g) => rests(g.id), 'So ').map((r) => (typeof r === 'string' ? r : `[${r.map((p) => p.text).join('|')}]`));
  expect(drawn(() => true)).toEqual(['So a well-known 好的 end']);
  // Nothing is lost or moved while some still rise, and a line may break wherever the field's would.
  expect(drawn((id) => id < 9)).toEqual(['So a well-', '[kn|o|w|n]', '[ ]', '[好]', '[的]', '[ |e|n|d]']);
});
