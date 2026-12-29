import { describe, expect, it } from 'vitest';
import { liveDictation, type LiveLink } from '../packages/companion/lib/live-dictation.js';

const sound = (n: number, first: number): Uint8Array => new Uint8Array(n).map((_, i) => (first + i) % 251);

describe('what you say on the phone, heard by Claude on your computer', () => {
  it('hears every byte in order, also what came while it opened and the last bit, before it stops', async () => {
    const heard: number[] = [];
    let open!: (r: { id: string }) => void;
    let stoppedAt = 0;
    const link: LiveLink = {
      start: () => new Promise((r) => (open = r)),
      hear: async (_id, b64) => (Buffer.from(b64, 'base64').forEach((b) => heard.push(b)), { text: `${heard.length}`, listening: true }),
      stop: async () => ((stoppedAt = heard.length), { text: 'all of it' }),
      cancel: async () => undefined,
    };
    const live = liveDictation(link, { words: () => {}, failed: () => {} });
    // More than one call takes, before it opened; then a bit too small for a call of its own.
    live.push(sound(200_000, 0));
    open({ id: 'a' });
    await new Promise((r) => setTimeout(r, 20));
    live.push(sound(100, 200_000));
    expect(await live.stop()).toBe('all of it');
    expect(stoppedAt).toBe(200_100);
    expect(Buffer.from(heard).equals(Buffer.from(sound(200_100, 0)))).toBe(true);
  });

  it('says once that it can’t go on, and lets go of one that opened after it was cancelled', async () => {
    const cancelled: string[] = [];
    const link: LiveLink = { start: async () => ({ id: 'b' }), hear: async () => ({ text: '', listening: false }), stop: async () => ({ text: '' }), cancel: async (id) => cancelled.push(id) };
    let failed = 0;
    const live = liveDictation(link, { words: () => {}, failed: () => failed++ });
    live.push(sound(9_000, 0));
    await new Promise((r) => setTimeout(r, 10));
    live.push(sound(9_000, 0));
    await expect(live.stop()).rejects.toThrow();
    expect([failed, cancelled]).toEqual([1, ['b']]);

    liveDictation(link, { words: () => {}, failed: () => failed++ }).cancel();
    await new Promise((r) => setTimeout(r, 10));
    expect([failed, cancelled]).toEqual([1, ['b', 'b']]);
  });
});
