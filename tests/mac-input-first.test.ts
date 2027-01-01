import { expect, it } from 'vitest';
import { GATHER_MS, InputFirst } from '../packages/mac/src/lib/input-first.js';

const key = (k: string, more = {}) => ({ key: k, metaKey: false, ctrlKey: false, ...more });

it('gathers others’ changes only while you write, never after something you did', () => {
  let now = 0;
  const input = new InputFirst(() => now);
  expect(input.wait()).toBe(0);
  input.key(key('a'), true);
  expect(input.wait()).toBe(GATHER_MS);
  now += 1_000;
  expect(input.wait()).toBe(0);
  for (const did of [() => input.key(key('Enter'), true), () => input.key(key('k', { metaKey: true }), true), () => input.key(key('j'), false), () => input.press()]) {
    input.key(key('a'), true);
    did();
    expect(input.wait()).toBe(0);
  }
});
