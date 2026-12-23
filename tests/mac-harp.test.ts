import { expect, it } from 'vitest';
import { brightAt, heartbeat, stringAt, STRINGS } from '../packages/mac/src/voice/harp.js';

const at = (over: object) => ({ t: 420, phase: 3, voice: 0, talking: 0, on: 1, ...over });
const strings = Array.from({ length: STRINGS }, (_, l) => l);

it('is the box’s outline at both corners, whatever the voice does, and all along once it’s closed', () => {
  for (const l of strings) {
    for (const x of [0, 1]) {
      const loud = at({ voice: 1, talking: 1 });
      expect(Math.abs(stringAt(l, x, loud)) + brightAt(l, x, loud)).toBeLessThan(0.01);
    }
    expect(Math.abs(stringAt(l, 0.5, at({ voice: 1, on: 0 })))).toBe(0);
  }
});

it('shows it listens while you’re quiet: lit between beats too, and never a jump from one beat to the next', () => {
  for (let t = 0; t < 4200; t += 16) {
    expect(brightAt(2, 0.5, at({ t }))).toBeGreaterThan(0.5);
    expect(Math.abs(heartbeat(t + 16) - heartbeat(t))).toBeLessThan(0.08);
  }
});
