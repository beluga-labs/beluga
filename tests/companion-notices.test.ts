import { describe, expect, it } from 'vitest';
import { keyOfNudge, markSeen, reachNow, readPrefs } from '../packages/companion/lib/notice-rules.js';
import { NUDGE_KEPT_MS, NudgeBox, nudgeNeed } from '../src/companion/nudge-box.js';
import type { NeedsYou } from '../src/companion/protocol.js';
import type { Nudge } from '../src/companion/push.js';

const nudge = (id: string, more: Partial<Nudge> = {}): Nudge => ({ kind: 'done', title: id, body: '', priority: 'normal', id, ...more });
const need = (more: Partial<NeedsYou> = {}): NeedsYou => ({
  id: 'approval:a1',
  kind: 'approval',
  title: 'Run it?',
  actions: [
    { label: 'Approve', tone: 'main', method: 'host.answerApproval', args: ['yes', 'a1'] },
    { label: 'Decline', tone: 'danger', method: 'host.answerApproval', args: ['no', 'a1'] },
  ],
  ...more,
});

describe('what a phone hasn’t confirmed', () => {
  it('is told again when it’s back, unless confirmed, answered since, replaced or old', () => {
    let now = 1_000;
    const box = new NudgeBox(() => now);
    box.add('p', nudge('old'));
    now += NUDGE_KEPT_MS + 1;
    box.add('p', nudge('confirmed'));
    box.add('p', nudge('first', { collapse: 'done:c' }));
    box.add('p', nudge('second', { collapse: 'done:c' }));
    box.add('p', nudge('waits', { need: { id: 'n1' } }));
    box.add('p', nudge('answered', { need: { id: 'n2' } }));
    box.told('p', ['confirmed']);
    expect(box.take('p', new Set(['n1'])).map((n) => n.id)).toEqual(['second', 'waits']);
    // Handed over: a phone that links twice hears it once.
    expect(box.take('p', new Set(['n1']))).toEqual([]);
    expect(box.settled('p', new Set(['n1']))).toEqual(['n2']);
    expect(box.settled('p', new Set(['n1']))).toEqual([]);
  });
});

describe('answering on the notification', () => {
  it('never offers a yes that must be read whole first, and opens the app for more than two lines can hold', () => {
    expect(nudgeNeed(need()).actions?.map((a) => a.label)).toEqual(['Approve', 'Decline']);
    expect(nudgeNeed(need({ readFirst: true })).actions?.map((a) => a.label)).toEqual(['Decline']);
    expect(nudgeNeed(need({ multi: true }))).toEqual({ id: 'approval:a1' });
    expect(nudgeNeed(need({ choices: ['a', 'b', 'c', 'd'].map((label) => ({ label })) })).actions).toBeUndefined();
    expect(nudgeNeed(need({ actions: [{ label: 'Send', tone: 'main', method: 'x', args: ['y'.repeat(9_000)] }] }))).toEqual({ id: 'approval:a1' });
  });
});

describe('the phone’s rules', () => {
  it('shows one that came twice once, and one without an id (an older computer’s) always', () => {
    const first = markSeen([], 'a');
    expect(first.fresh).toBe(true);
    expect(markSeen(first.seen, 'a').fresh).toBe(false);
    expect(markSeen(first.seen, undefined).fresh).toBe(true);
  });

  it('keeps problems and whales off for someone who had turned Finished off', () => {
    expect(readPrefs({ done: false })).toMatchObject({ needsYou: true, done: false, problems: false, pod: false });
    expect(keyOfNudge({ kind: 'done', sort: 'something newer' })).toBe('done');
  });

  it('says notifications reach the phone only when nothing is in the way', () => {
    const fine = { permission: 'granted', canStay: true, stay: true, unrestricted: true, linked: true, quiet: false };
    expect(reachNow(fine)).toBe('yes');
    expect(reachNow({ ...fine, permission: 'denied' })).toBe('blocked');
    expect(reachNow({ ...fine, stay: false })).toBe('open-only');
    expect(reachNow({ ...fine, unrestricted: false })).toBe('battery');
    expect(reachNow({ ...fine, linked: false })).toBe('reconnecting');
  });
});
