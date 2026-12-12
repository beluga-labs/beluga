import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mcpHooks } from '../src/capabilities/adapters/claude-settings.js';
import { SwitchFile } from '../src/capabilities/adapters/switch-file.js';
import { NO_CHOICE } from '../src/capabilities/ports/switch-log.js';
import { CapabilitySwitch } from '../src/capabilities/switch.js';
import { asksNow, Switching } from '../src/capabilities/switching.js';
import { PHONE } from '../src/companion/coverage.js';
import { needsYou } from '../src/companion/needs-you.js';
import { detectNotices } from '../src/core/notify.js';
import { initialState, Store } from '../src/core/store.js';
import { EXTERNAL_ACCESS } from '../src/external/coverage.js';
import { METHODS } from '../src/ipc/api.js';
import type { Comparison } from '../src/shared/capability-compare.js';
import type { SearchSwitchState } from '../src/shared/capability-switch.js';

/** The proposal to let agents search, and your answer (BLG-17). */

const bar = (top5: number, met = top5 >= 0.9, calls = 120): Comparison => ({ kind: 'owner', scores: { agent: [], owner: [] }, bar: { calls, days: 9, top5, met }, missed: [], left: [] });

function rig(first: Comparison, file: string | null = null) {
  const now = { result: first, available: true, at: 1_000 };
  const shown: SearchSwitchState[] = [];
  const choice = new CapabilitySwitch(new SwitchFile(file));
  const switching = new Switching({
    choice,
    available: () => now.available,
    comparison: () => now.result,
    setup: async () => ({ saves: 42_000, stays: [{ name: 'slack', why: 'sign-in' }], hooks: ['mcp__linear__.*'] }),
    projects: () => [{ root: '/work', name: 'work' }],
    show: (s) => void shown.push(s),
    now: () => now.at++,
  });
  return { now, shown, choice, switching, pending: () => shown.at(-1)?.proposal };
}

describe('when Beluga proposes it', () => {
  it('once the bar is met, once; after a no, only when the result is clearly better', async () => {
    const t = rig(bar(0.5));
    await t.switching.look();
    expect(t.pending()).toBeUndefined();
    t.now.result = bar(0.91);
    await t.switching.look();
    const first = t.pending()!;
    expect(first.detail).toContain('91%');
    for (const words of ['42k', 'slack', 'mcp__linear__.*']) expect(first.detail).toContain(words);
    await t.switching.look();
    expect(t.pending()).toEqual(first);

    t.switching.answer(first.id, false);
    expect(t.pending()).toBeUndefined();
    t.now.result = bar(0.93);
    await t.switching.look();
    expect(t.pending()).toBeUndefined();
    // A third fewer misses: 9% down to 6%.
    t.now.result = bar(0.945);
    await t.switching.look();
    expect(t.pending()?.id).not.toBe(first.id);
    expect(t.pending()).toBeDefined();
  });

  it('never while it is on, or with your own connections off', async () => {
    expect(asksNow(bar(0.99), { ...NO_CHOICE, on: true })).toBe(false);
    const t = rig(bar(0.95));
    t.now.available = false;
    await t.switching.look();
    expect(t.pending()).toBeUndefined();
  });
});

describe('what you decide', () => {
  it('a yes turns it on; an answer that comes later, from another screen, changes nothing', async () => {
    const t = rig(bar(0.95));
    await t.switching.look();
    const { id } = t.pending()!;
    t.switching.answer(id, true);
    expect(t.shown.at(-1)).toEqual({ on: true });
    t.switching.answer(id, false);
    expect(t.choice.choice.on).toBe(true);
  });

  it('early only when you say so, after hearing what is missing', async () => {
    const t = rig(bar(0.5, false, 40));
    expect(() => t.switching.turn(true)).toThrow('40 of 100 calls');
    expect((await t.switching.view()).missing).toHaveLength(2);
    t.switching.turn(true, true);
    expect(t.choice.choice.on).toBe(true);
  });

  it('back is one call, for the next run, and Beluga doesn’t ask again for the same result', async () => {
    const t = rig(bar(0.95));
    t.switching.turn(true);
    expect(t.choice.onIn('/work')).toBe(true);
    t.switching.turn(false);
    expect(t.choice.onIn('/work')).toBe(false);
    await t.switching.look();
    expect(t.pending()).toBeUndefined();
  });

  it('a project can stay out, and it is kept', () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'switch-')), 'capability-switch.json');
    const t = rig(bar(0.95), file);
    t.switching.turn(true);
    t.switching.project('/work', false);
    expect(() => t.switching.project('/other', false)).toThrow();
    const again = new CapabilitySwitch(new SwitchFile(file));
    expect([again.onIn('/work'), again.onIn('/other'), again.onIn(undefined)]).toEqual([false, true, true]);
    // A file that can't be read is off.
    writeFileSync(file, '{');
    expect(new CapabilitySwitch(new SwitchFile(file)).onIn(undefined)).toBe(false);
  });
});

describe('who can answer', () => {
  const ours = METHODS.filter((m) => /^capabilities\.(searchSwitch|setSearch|setProjectSearch|answerSearch)$/.test(m));

  it('no agent, at any trust level; the proposal also from your phone', () => {
    expect(ours).toHaveLength(4);
    for (const m of ours) expect(EXTERNAL_ACCESS[m], m).toHaveProperty('refused');
    expect(ours.filter((m) => PHONE[m] === 'phone')).toEqual(['capabilities.answerSearch']);
  });

  it('it waits for you on the Mac and the phone, and is gone from both once answered', async () => {
    const store = new Store(initialState('r'));
    const before = store.getState();
    store.dispatch({ type: 'search_switch', state: { on: false, proposal: { id: 'search:1', at: 1, title: 'Let your agents search?', detail: 'Because.' } } });
    const asked = store.getState();
    expect(needsYou(asked)).toMatchObject([{ id: 'search:1', kind: 'decision', actions: [{ method: 'capabilities.answerSearch', args: [{ id: 'search:1', yes: true }] }, { args: [{ id: 'search:1', yes: false }] }] }]);
    expect(detectNotices(before, asked)).toMatchObject([{ kind: 'needsYou', need: 'search:1' }]);
    store.dispatch({ type: 'search_switch', state: { on: true } });
    expect(needsYou(store.getState())).toEqual([]);
  });
});

it('finds your Claude hooks that are for MCP tools', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'hooks-'));
  writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'mcp__linear__.*', hooks: [] }, { matcher: 'Bash', hooks: [] }, { hooks: [] }], PostToolUse: [{ matcher: 'mcp__linear__.*' }] } }));
  expect(mcpHooks({ vars: { CLAUDE_CONFIG_DIR: home }, managed: '/none' })).toEqual(['mcp__linear__.*']);
});
