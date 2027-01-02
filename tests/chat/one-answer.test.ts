import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LATE_MS, OLDER_MS, OneAnswer, SETTLE_MS, UNCLAIMED_MS } from '../../src/core/chat/one-answer.js';

/** A friend's chat ask that reaches every computer of yours is answered by one of them. */

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Computers A and B, linked; each thinks `target` was used last. */
function pair(target: Record<string, string>, older = false) {
  const ran: string[] = [];
  const left: string[] = [];
  const on = new Set([A, B]);
  const all = new Map<string, OneAnswer>();
  const make = (self: string): OneAnswer =>
    new OneAnswer({
      self,
      hasOthers: () => true,
      linked: () => (on.has(self) ? [...on].filter((x) => x !== self) : []),
      follows: () => !older,
      target: () => target[self]!,
      // A frame takes a moment between them.
      send: (channel, payload) => {
        for (const [addr, c] of all) if (addr !== self && on.has(addr) && on.has(self)) setTimeout(() => c.heard(self, channel, payload), 50);
        return 1;
      },
    });
  for (const x of [A, B]) all.set(x, make(x));
  const arrive = (at: string, opts: { ts?: number; answered?: () => boolean } = {}): void =>
    all.get(at)!.take({ id: 'm1', ts: opts.ts ?? Date.now(), answered: opts.answered ?? (() => false), run: () => ran.push(at), left: () => left.push(at) });
  return { ran, left, on, all, arrive };
}

describe('which computer answers', () => {
  it('the one used last does, and the other leaves it', async () => {
    const r = pair({ [A]: B, [B]: B });
    r.arrive(A);
    r.arrive(B);
    await vi.advanceTimersByTimeAsync(OLDER_MS);
    expect(r.ran).toEqual([B]);
    expect(r.left).toEqual([A]);
  });

  it('one does when each thinks it is its own, and when each thinks it is the other’s', async () => {
    for (const target of [{ [A]: A, [B]: B }, { [A]: B, [B]: A }]) {
      const r = pair(target);
      r.arrive(A);
      r.arrive(B);
      await vi.advanceTimersByTimeAsync(OLDER_MS);
      expect(r.ran).toEqual([A]);
      expect(r.left).toEqual([B]);
    }
  });

  it('the other takes over when the one used last goes before it starts, or never takes it', async () => {
    const gone = pair({ [A]: B, [B]: B });
    gone.arrive(A);
    gone.arrive(B);
    await vi.advanceTimersByTimeAsync(SETTLE_MS / 2);
    gone.on.delete(B);
    gone.all.get(B)!.stop();
    await vi.advanceTimersByTimeAsync(UNCLAIMED_MS);
    expect(gone.ran).toEqual([A]);

    const silent = pair({ [A]: B, [B]: B });
    silent.arrive(A);
    await vi.advanceTimersByTimeAsync(UNCLAIMED_MS + 2 * SETTLE_MS);
    expect(silent.ran).toEqual([A]);
  });

  it('an older Beluga among them answers by itself; this one only when it did not', async () => {
    const r = pair({ [A]: A, [B]: B }, true);
    let answered = false;
    r.arrive(A, { answered: () => answered });
    await vi.advanceTimersByTimeAsync(OLDER_MS / 2);
    answered = true;
    await vi.advanceTimersByTimeAsync(OLDER_MS);
    expect([r.ran, r.left]).toEqual([[], [A]]);

    const quiet = pair({ [A]: A, [B]: B }, true);
    quiet.arrive(A);
    await vi.advanceTimersByTimeAsync(OLDER_MS + 2 * SETTLE_MS);
    expect(quiet.ran).toEqual([A]);
  });

  it('a computer that wakes up to an ask hears that another has it', async () => {
    const r = pair({ [A]: A, [B]: B });
    r.on.delete(A);
    r.arrive(B);
    expect(r.ran).toEqual([B]); // alone: at once
    await vi.advanceTimersByTimeAsync(8_000);
    r.arrive(A, { ts: Date.now() - 8_000 });
    await vi.advanceTimersByTimeAsync(LATE_MS / 2);
    r.on.add(A);
    r.all.get(B)!.linked(A);
    await vi.advanceTimersByTimeAsync(LATE_MS);
    expect(r.ran).toEqual([B]);
    expect(r.left).toEqual([A]);
  });
});
