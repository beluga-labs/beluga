import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { usedAgent } from '../src/core/sentinel/agent-use.js';
import { TOLD_AGAIN_MS, onlyTrouble } from '../src/core/sentinel/condition.js';
import type { Sentinel, StepDraft, StepOnly } from '../src/core/sentinel/model.js';
import { fakeShell, setup, until } from './sentinel-fakes.js';

/** Only when something holds (docs/sentinel.md §1, "Only when"): a whale that looks with plain code and asks its agent only when something is up. */

type S = ReturnType<typeof setup>;
const DAY = 24 * 60 * 60_000;
const source = { kind: 'command', command: 'numbers', format: 'auto' } as const;
const keep: StepDraft = { kind: 'measure', name: 'Count sign-ups', from: 'source', source, metrics: [{ name: 'signups', label: 'New sign-ups' }] };
const under14: StepOnly = { when: 'number', metric: 'signups', is: 'under', than: 14 };
const ask = (only: StepOnly): StepDraft => ({ kind: 'claude', name: 'Say why', where: 'project', prompt: 'Look into it', only });
const tell: StepDraft = { kind: 'notify', name: 'Tell me', phone: false };

/** A whale whose source answers what `rows` holds, on a clock of its own. */
function watcher(steps: readonly StepDraft[], rows: () => Record<string, unknown>[] | string, more: Parameters<typeof setup>[0] = {}) {
  const clock = { now: Date.UTC(2027, 0, 2, 9) };
  const s = setup({ now: () => clock.now, fetchSource: async () => { const r = rows(); return typeof r === 'string' ? r : { rows: r as never, columns: Object.keys(r[0] ?? {}) }; }, reply: () => 'Sign-ups fell', ...more });
  const made = s.sentinels.create({ name: 'Sign-ups', projectId: 'api', steps, notify: 'off' });
  const run = async (after = 60_000) => {
    clock.now += after;
    const id = s.sentinels.start(made.id, 'you').id;
    await until(() => !['queued', 'running'].includes(s.sentinels.runGet(id).run.state));
    return s.sentinels.runGet(id).run;
  };
  return { ...s, made, run, clock };
}
const points = (s: Pick<S, 'store'>, id: string) => s.store.getState().sentinel.metrics?.[id]?.['signups']?.points.map((p) => p.value);

describe('a step with a condition', () => {
  it('asks the agent once for a problem, with what held and its limit, and no agent when all is well', async () => {
    let n = 20;
    const w = watcher([keep, ask(under14), tell], () => [{ signups: n }]);
    const well = await w.run();
    expect(well).toMatchObject({ state: 'skipped', why: 'New sign-ups is 20, not under 14' });
    expect(well.steps.map((x) => x.state)).toEqual(['done', 'skipped', 'skipped']);
    expect(usedAgent(well, w.made.steps)).toBe(false);
    expect([w.asked.length, w.notices.length]).toEqual([0, 0]);
    // The number is kept also when nothing was wrong.
    expect(points(w, w.made.id)).toEqual([20]);

    n = 9;
    const bad = await w.run();
    expect(bad.state).toBe('done');
    expect(usedAgent(bad, w.made.steps)).toBe(true);
    expect(w.notices).toHaveLength(1);
    // Still so: not again. Over and back: again. Still there after 14 days: again.
    expect((await w.run()).state).toBe('skipped');
    expect(w.asked).toHaveLength(1);
    n = 30;
    await w.run();
    n = 9;
    await w.run();
    expect(w.asked).toHaveLength(2);
    await w.run(TOLD_AGAIN_MS - DAY);
    expect(w.asked).toHaveLength(2);
    await w.run(2 * DAY);
    expect(w.asked).toHaveLength(3);
  });

  it('tells the agent what held, and counts as told only once the run went through', async () => {
    let brief = '';
    const w = watcher([keep, ask(under14), tell], () => [{ signups: 9 }], { reply: () => undefined });
    w.clock.now += 1;
    const id = w.sentinels.start(w.made.id, 'you').id;
    await until(() => w.asked.length === 1);
    brief = w.sentinels.forRun(w.asked[0]!.channel, 'p-me')!.brief;
    expect(brief).toContain('New sign-ups is 9, under the limit of 14');
    // It was stopped before you heard of it: the next run asks again.
    w.sentinels.stop(id);
    await until(() => w.sentinels.runGet(id).run.state === 'stopped');
    w.sentinels.start(w.made.id, 'you');
    await until(() => w.asked.length === 2);
  });

  it('a number that could not be read is never “all is well”: what can be read is still told, and the run fails aloud', async () => {
    const two: StepDraft = { ...keep, metrics: [{ name: 'signups', label: 'New sign-ups' }, { name: 'payments' }] } as StepDraft;
    const w = watcher([two, { kind: 'notify', name: 'Payments', phone: false, only: { when: 'number', metric: 'payments', is: 'under', than: 5 } }, { kind: 'notify', name: 'Few sign-ups', phone: false, only: under14 }], () => [{ signups: 9 }]);
    const run = await w.run();
    expect(run.state).toBe('failed');
    expect(run.why).toContain('payments');
    expect(run.steps.map((x) => x.state)).toEqual(['failed', 'skipped', 'done']);
    // With notify off too: the one about sign-ups, and that the check broke.
    expect(w.notices.map((x) => x.kind)).toEqual(['done', 'problems']);
    expect(w.notices[0]!.body).toBe('New sign-ups is 9, under the limit of 14');
    // Told already: only that it is still broken.
    await w.run();
    expect(w.notices.filter((x) => x.kind === 'done')).toHaveLength(1);

    const gone = watcher([keep, ask(under14)], () => 'connection refused');
    expect((await gone.run()).state).toBe('failed');
    expect(gone.asked).toHaveLength(0);
    expect(gone.notices.map((x) => x.kind)).toEqual(['problems']);
  });

  it('a change, against an earlier run', async () => {
    let n = 100;
    const w = watcher([keep, { ...tell, only: { when: 'change', metric: 'signups', way: 'down', by: 20, percent: true, since: 'previous' } }], () => [{ signups: n }]);
    expect((await w.run()).state).toBe('skipped');
    n = 85;
    expect((await w.run()).state).toBe('skipped');
    n = 60;
    expect((await w.run()).state).toBe('done');
  });

  it('a list: nothing found is no failure, and each thing found is told once', async () => {
    let rows: Record<string, unknown>[] = [];
    const list: StepDraft = { kind: 'measure', name: 'Failed jobs', from: 'source', source, metrics: [{ name: 'jobs', kind: 'rows' }] };
    const w = watcher([list, ask({ when: 'found' })], () => rows);
    expect(await w.run()).toMatchObject({ state: 'skipped', why: '“Failed jobs” found nothing' });
    rows = [{ id: 1, tries: 1 }];
    expect((await w.run()).state).toBe('done');
    // The same job, tried once more.
    rows = [{ id: 1, tries: 2 }];
    expect((await w.run()).state).toBe('skipped');
    rows = [{ id: 1, tries: 2 }, { id: 2, tries: 1 }];
    expect((await w.run()).steps[1]!.checked?.why).toBe('“Failed jobs” found 2');
    expect(w.asked).toHaveLength(2);
  });

  it('an agent hears when its condition could never hold', () => {
    const steps = [{ ...keep, id: 'a' }, { ...ask({ when: 'number', metric: 'sign-ups', is: 'under', than: 1 }), id: 'b' }] as Sentinel['steps'];
    expect(onlyTrouble(steps)).toContain('sign-ups');
    expect(onlyTrouble([steps[0]!, { ...steps[1]!, only: under14 }])).toBeUndefined();
  });
});

describe('thinking by itself', () => {
  const pace = (s: Sentinel) => s.bot?.thinks;
  const always: StepDraft = { kind: 'claude', name: 'Brief me', where: 'project', prompt: 'Brief me' };
  const stops: StepDraft = { kind: 'script', name: 'Look', command: 'echo fine > "$WHALE_STOP"', cwd: 'home', timeoutSec: 60 };

  it('is off for a new whale that only watches, and for no other', () => {
    const { sentinels } = setup();
    const made = (steps: StepDraft[], access: Sentinel['access'] = 'look') => pace(sentinels.create({ name: 'One', projectId: 'api', access, steps }));
    expect([made([keep, ask(under14), tell]), made([stops, always]), made([keep])]).toEqual(['off', 'off', 'off']);
    expect([made([always]), made([keep, always]), made([always, ask({ when: 'found' })]), made([keep, ask(under14)], 'work'), made([])]).toEqual(['calm', 'calm', 'calm', 'calm', 'calm']);
  });

  it('is settled by the first steps of one made empty; your choice, and one that is there already, stay', () => {
    const { sentinels } = setup();
    const empty = () => sentinels.create({ name: 'New' }).id;
    const steps = [keep, ask(under14)];
    const a = empty();
    expect(pace(sentinels.update(a, { steps }))).toBe('off');
    expect(pace(sentinels.update(a, { bot: { thinks: 'calm' } }))).toBe('calm');
    expect(pace(sentinels.update(a, { steps: [...steps, tell] }))).toBe('calm');
    expect(pace(sentinels.update(empty(), { steps, bot: { thinks: 'calm' } }))).toBe('calm');
    const was = sentinels.create({ name: 'Brief', projectId: 'api', steps: [always] });
    expect(pace(sentinels.update(was.id, { steps }))).toBe('calm');
  });
});

describe('a script with nothing to do', () => {
  const steps: StepDraft[] = [{ kind: 'script', name: 'Look', command: 'check', cwd: 'home', timeoutSec: 60 }, { kind: 'claude', name: 'Say it', where: 'project', prompt: 'Say it' }];

  it('ends the run quietly with its reason, and a broken one still fails', async () => {
    let exitCode = 0;
    const sh = fakeShell((_c, env) => {
      writeFileSync(env['WHALE_STOP']!, 'no new failures\n');
      return { exitCode, output: 'NO NEW FAILURES\n' };
    });
    const s = setup({ shell: sh.shell });
    const made = s.sentinels.create({ name: 'Look', projectId: 'api', steps });
    const go = async () => {
      const id = s.sentinels.start(made.id, 'you').id;
      await until(() => s.sentinels.runGet(id).run.state !== 'running');
      return s.sentinels.runGet(id).run;
    };
    expect(await go()).toMatchObject({ state: 'skipped', headline: 'No new failures', why: 'no new failures' });
    expect([s.asked.length, s.notices.length, s.sentinels.get(made.id)!.failures]).toEqual([0, 0, 0]);
    exitCode = 2;
    expect((await go()).state).toBe('failed');
  });

  it('printing it changes nothing: whales from before run as they did', async () => {
    const s = setup({ reply: () => 'Said', shell: fakeShell(() => ({ output: 'WHALE_STOP\n' })).shell });
    const made = s.sentinels.create({ name: 'Look', projectId: 'api', steps });
    const id = s.sentinels.start(made.id, 'you').id;
    await until(() => s.sentinels.runGet(id).run.state === 'done');
    expect(s.asked).toHaveLength(1);
  });
});
