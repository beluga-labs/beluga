import { describe, expect, it } from 'vitest';
import { botChannel } from '../src/core/sentinel/bot.js';
import { type Decision, PACE, dueMoment, freeAt, metMoments, mindIn, momentOf, neverIdle, refused, withMoment } from '../src/core/sentinel/mind.js';
import type { MetricSeries, Mind, Moment, Thought } from '../src/core/sentinel/model.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** A sentinel thinks by itself (docs/sentinel-bots.md, It thinks). */

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const thought = (at: number): Thought => ({ id: `t${at}`, at, about: 'x', words: 'y', did: 'nothing' });
const moment = (id: string, at: number, why = id): Moment => ({ id, why, setAt: 0, at });
const mind = (over: Partial<Mind> = {}): Mind => ({ moments: [], thoughts: [], ...over });
const refunds: MetricSeries = { sentinelId: 's', name: 'refunds', label: 'Refunds', unit: 'count', better: 'down', kind: 'number', points: [{ at: NOW, value: 4, runId: 'r' }] };
const local = (t: string) => Date.parse(t);

describe('when it thinks', () => {
  it('as often as you let it: a gap between two, and so many a day', () => {
    expect(freeAt(mind(), 'off', NOW)).toBe(Number.POSITIVE_INFINITY);
    expect(freeAt(mind({ thoughts: [thought(NOW - HOUR)] }), 'calm', NOW)).toBe(NOW - HOUR + PACE.calm.gap);
    const day = mind({ thoughts: [20, 12, 5].map((h) => thought(NOW - h * HOUR)) });
    expect(freeAt(day, 'calm', NOW)).toBe(NOW + 4 * HOUR);
    expect(freeAt(day, 'free', NOW)).toBeLessThanOrEqual(NOW);
  });

  it('about the moment that came first; a number it waits for makes one come', () => {
    expect(dueMoment(mind({ moments: [moment('b', NOW - 1), moment('a', NOW - 5), moment('c', NOW + 5)] }), 'calm', NOW)?.id).toBe('a');
    const waits = mind({ moments: [{ id: 'm', why: 'too many refunds', setAt: 0, when: { metric: 'refunds', is: 'above', value: 3 } }] });
    expect(metMoments(waits, { refunds }, NOW).moments[0]!.at).toBe(NOW);
    expect(metMoments({ ...waits, moments: [{ ...waits.moments[0]!, when: { metric: 'refunds', is: 'above', value: 4 } }] }, { refunds }, NOW).moments[0]!.at).toBeUndefined();
  });

  it('takes a time ahead or a number it keeps, and says why not', () => {
    expect(momentOf({ why: 'later', in_minutes: 60 }, 'm', {}, NOW, local).at).toBe(NOW + HOUR);
    expect(momentOf({ why: 'refunds', when: { number: 'Refunds', is: 'above', value: 9 } }, 'm', { refunds }, NOW, local).when?.metric).toBe('refunds');
    expect(() => momentOf({ why: 'x', at: '2001-01-01T00:00' }, 'm', {}, NOW, local)).toThrow('passed');
    expect(() => momentOf({ why: 'x', when: { number: 'sales', is: 'above', value: 9 } }, 'm', { refunds }, NOW, local)).toThrow('you keep refunds');
    expect(() => momentOf({ why: 'x' }, 'm', {}, NOW, local)).toThrow('Say when');
  });

  it('keeps the nearest few, one a reason, and never none', () => {
    const many = [1, 2, 3, 4, 5].reduce((m, i) => withMoment(m, moment(`m${i}`, NOW + i)), mind());
    expect(withMoment(many, moment('m6', NOW + 0.5)).moments.map((m) => m.id)).not.toContain('m5');
    expect(withMoment(many, { ...moment('new', NOW + 9), why: 'M1' }).moments.filter((m) => m.why.toLowerCase() === 'm1')).toHaveLength(1);
    expect(neverIdle(mind(), 'm', NOW, NOW + HOUR).moments[0]!.at).toBe(NOW + HOUR);
    expect(neverIdle(many, 'm', NOW, NOW + HOUR)).toBe(many);
  });

  it('reads back what was kept, and nothing broken', () => {
    const kept = mind({ moments: [moment('a', NOW)], thoughts: [thought(NOW)] });
    expect(mindIn(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(mindIn({ moments: [{ id: 1 }], thoughts: 'no' })).toBeUndefined();
  });
});

describe('what comes of it', () => {
  it('only what you let it decide', () => {
    const ask: Decision = { thought: 't', decide: 'ask', say: 'Shall I?', answers: ['Yes', 'No'] };
    expect(refused(ask, 'tell')).toContain('only nothing, tell');
    expect(refused(ask, 'suggest')).toBeUndefined();
    expect(refused({ ...ask, answers: ['Yes', ' yes'] }, 'act')).toContain('two to four');
    expect(refused({ ...ask, decide: 'run' }, 'suggest')).toBeDefined();
  });

  /** One that is on, asked to think; its agent decides as given. */
  const thinks = async (initiative: 'tell' | 'suggest' | 'act', decide: (tools: NonNullable<ReturnType<ReturnType<typeof setup>['sentinels']['forRun']>>['tools']) => void) => {
    const s = setup();
    const made = s.sentinels.create({ ...brief, access: 'work', bot: { initiative } });
    s.sentinels.pause(made.id, false);
    s.sentinels.think(made.id);
    await until(() => s.asked.length === 1);
    const at = s.asked[0]!.channel;
    const run = s.sentinels.forRun(at, 'p-me')!;
    const shown = s.store.getState().sentinel.thinking?.[made.id];
    decide(run.tools);
    s.asked[0]!.answer('ok');
    await until(() => !s.store.getState().sentinel.thinking?.[made.id]);
    const chat = s.store.getState().sentinel.chats!.chats.find((c) => c.sentinelId === made.id)!;
    const last = s.store.getState().log.filter((l) => l.type === 'chat' && l.channel === botChannel(made.id)).at(-1);
    return { ...s, id: made.id, run, shown, chat, last };
  };

  it('a question comes with the thought behind it; no run and no chat stay behind', async () => {
    const t = await thinks('suggest', (tools) => tools.decide!({ thought: 'It rains at five, and they walk home.', decide: 'ask', say: 'Leave a bit earlier today?', answers: ['Remind Me at 4', 'No'], think_again: [{ why: 'See if it cleared up', in_minutes: 90 }] }));
    expect(t.chat.ask).toMatchObject({ choices: ['Remind Me at 4', 'No'], thought: 'It rains at five, and they walk home.' });
    expect(t.last).toMatchObject({ bot: { kind: 'ask', thought: 'It rains at five, and they walk home.' } });
    expect(t.chat.mind).toMatchObject({ thoughts: [{ did: 'ask' }], moments: [{ why: 'See if it cleared up' }] });
    expect(t.sentinels.runsOf(t.id)).toEqual([]);
    expect(t.shown).toBeDefined();
  });

  it('a thought that leads to nothing says nothing in the chat', async () => {
    const t = await thinks('suggest', (tools) => tools.decide!({ thought: 'All quiet.', decide: 'nothing' }));
    expect(t.last).toMatchObject({ bot: { kind: 'hello' } });
    expect(t.chat.mind!.thoughts[0]).toMatchObject({ words: 'All quiet.', did: 'nothing' });
  });

  it('it changes no sentinel, itself neither; it works as far as you let it', async () => {
    const t = await thinks('act', (tools) => {
      expect(() => tools.update('Morning brief', { name: 'Other' })).toThrow();
      expect(() => tools.resume('Morning brief')).toThrow();
      tools.decide!({ thought: 'Two reviews came in, better now than tomorrow.', decide: 'run' });
    });
    expect(t.run.access).toBe('work');
    await until(() => t.sentinels.runsOf(t.id).length === 1);
    expect(t.sentinels.runGet(t.sentinels.runsOf(t.id)[0]!.id).run.trigger.thought).toBe('Two reviews came in, better now than tomorrow.');
    const looks = await thinks('suggest', (tools) => tools.decide!({ thought: 't', decide: 'nothing' }));
    expect(looks.run.access).toBe('look');
  });

  it('what it notices by itself, it thinks about first; one that doesn’t think says the ready words', async () => {
    const twice = async (thinks: 'off' | 'calm') => {
      const s = setup({ shell: async () => ({ exitCode: 1, output: 'no such table', truncated: false, timedOut: false, ms: 1 }) });
      const made = s.sentinels.create({ name: 'Signups', trigger: { kind: 'manual' }, bot: { thinks }, steps: [{ kind: 'script', name: 'Count', command: 'count', cwd: 'home', timeoutSec: 10 }] });
      s.sentinels.pause(made.id, false);
      for (let i = 1; i <= 2; i++) {
        s.sentinels.start(made.id, 'you');
        await until(() => s.sentinels.runsOf(made.id).filter((r) => r.endedAt).length === i);
      }
      return { ...s, ask: s.store.getState().sentinel.chats!.chats.find((c) => c.sentinelId === made.id)!.ask };
    };
    const ready = await twice('off');
    expect(ready.ask?.choices).toEqual(['Look Into It', 'Leave It']);
    const thinks = await twice('calm');
    await until(() => thinks.asked.length === 1);
    expect(thinks.ask).toBeUndefined();
    expect(thinks.sentinels.forRun(thinks.asked[0]!.channel, 'p-me')!.brief).toContain('the same problem twice in a row');
  });
});
