import { describe, expect, it } from 'vitest';
import { PassedCalls } from '../src/agent/mcp-gateway.js';

describe('the calls that passed a run’s approvals', () => {
  const calls = (answer = false): { calls: PassedCalls; asked: unknown[] } => {
    const asked: unknown[] = [];
    return { asked, calls: new PassedCalls(async (name, args) => (asked.push([name, args]), answer), 60) };
  };

  it('while you are asked, no call runs: not the one that waits, nor one with a name written another way', async () => {
    const { calls: c } = calls();
    c.pass('1', 'mcp__s__get_item', { to: 'ann' });
    const answer = c.hold('mcp__s__get_item', { to: 'ann' });
    expect(await c.may('s', 'get.item', { to: 'ann' })).toBe(false);
    answer(false);
    expect(await c.may('s', 'get.item', { to: 'ann' })).toBe(false);
    c.pass('2', 'mcp__s__get_item', { to: 'ann' });
    c.hold('mcp__s__get_item', { to: 'ann' })(true);
    expect(await c.may('s', 'get.item', { to: 'ann' })).toBe(true);
    expect(await c.may('s', 'get.item', { to: 'ann' })).toBe(false);
  });

  it('a call its agent named, and nothing let through, asks you about what it is', async () => {
    const { calls: c, asked } = calls(true);
    c.see('1', 'mcp__s__send', { to: 'ann' });
    expect(await c.may('s', 'send', { to: 'bob' }, '1')).toBe(true);
    expect(asked).toEqual([['mcp__s__send', { to: 'bob' }]]);
    expect(await c.may('s', 'other', {}, '1')).toBe(false);
  });

  it('the order of the arguments changes nothing', async () => {
    const { calls: c } = calls();
    c.pass('1', 'mcp__s__t', { a: 1, b: { c: [1, 2], d: 2 } });
    expect(await c.may('s', 't', { b: { d: 2, c: [1, 2] }, a: 1 }, '1')).toBe(true);
  });
});
