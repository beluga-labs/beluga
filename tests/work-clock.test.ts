import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentBackend, AgentRunInput, FollowUp } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { setAwakeClock } from '../src/core/awake-clock.js';
import { StatsCounter } from '../src/core/stats/counter.js';
import { SILENT_MS, WorkClock } from '../src/core/stats/work-clock.js';
import { Store, initialState } from '../src/core/store.js';
import type { BodyInput, BodyOf } from '../src/protocol.js';
import { statDay } from '../src/shared/stats.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const START = new Date(2026, 5, 10, 9).getTime();
const sub = (id: string, phase: string, kind = 'agent'): [string, string] => ['sub', JSON.stringify({ id, phase, kind })];
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => {
  setAwakeClock(undefined);
  vi.useRealTimers();
});

describe('the work clock', () => {
  const clocked = () => {
    let total = 0;
    const clock = new WorkClock((ms) => (total += ms));
    return { clock, minutes: () => (clock.stop(), Math.round(total / MIN)) };
  };

  it('stops while only a command is left running, and goes on with the next turn', async () => {
    const { clock, minutes } = clocked();
    await pass(10 * MIN);
    clock.turn(false);
    await pass(100 * MIN);
    clock.turn(true);
    await pass(5 * MIN);
    expect(minutes()).toBe(15);
  });

  it('pauses for your answer, unless a sub-agent that asks nothing works on', async () => {
    const { clock, minutes } = clocked();
    const answerAfter = (ms: number) => () => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const question = clock.whileAsking(answerAfter(60 * MIN), 'main');
    await pass(20 * MIN);
    clock.heard(...sub('a', 'start'));
    clock.heard(...sub('shell', 'start', 'background'));
    await pass(7 * MIN);
    clock.heard(...sub('a', 'done'));
    await pass(33 * MIN);
    await question;
    // The sub-agent itself asks to use a tool: nobody works.
    clock.heard(...sub('b', 'start'));
    const tool = clock.whileAsking(answerAfter(30 * MIN), 'any');
    await pass(30 * MIN);
    await tool;
    await pass(2 * MIN);
    expect(minutes()).toBe(9);
  });

  it('leaves out the computer’s sleep, and a run that went silent', async () => {
    const slept = clocked();
    setAwakeClock(undefined);
    // Asleep no timer runs: the clock jumps.
    await pass(5 * MIN);
    vi.setSystemTime(Date.now() + 8 * HOUR);
    await pass(5 * MIN);
    expect(slept.minutes()).toBeLessThanOrEqual(11);

    const stuck = clocked();
    await pass(20 * HOUR);
    expect(stuck.minutes()).toBe(SILENT_MS / MIN);
  });
});

it('counts a run’s work once, whatever is sent into it, on the day it was done', async () => {
  const CHAT = 'ws:chat1';
  vi.setSystemTime(new Date(2026, 5, 10, 23, 49, 30));
  const store = new Store({ ...initialState('room', 'auto'), selfId: 'me' });
  let run: AgentRunInput | undefined;
  let finish = (): void => undefined;
  let send: ((f: FollowUp) => boolean) | undefined;
  const followed: FollowUp[] = [];
  const agent: AgentBackend = { run: (input) => ((run = input), new Promise((resolve) => (finish = () => resolve('done')))) };
  const host = new AgentHost({
    store,
    selfId: () => 'me',
    send: (body: BodyInput) => {
      if (body.kind === 'agent_event') store.dispatch({ type: 'agent_event', owner: 'me', ts: Date.now(), ...body } as never);
      return true;
    },
    agent: () => agent,
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: () => new Promise((resolve) => setTimeout(() => resolve({ kind: 'skip' }), HOUR)), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => MIN,
    refreshUsage: async () => undefined,
    workspaces: { place: () => ({ cwd: '/p/chat1', additionalDirectories: [], autoEdit: true, onSession: () => undefined }), ensureLoaded: () => undefined, inChannel: () => undefined, agentIn: () => undefined, refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
  });
  const stats = new StatsCounter({ store, file: null, historyDir: null, listPrs: null });
  stats.start();
  host.onWorked = (id, ms) => stats.worked(id, ms);
  const ask = (requestId: string): Promise<void> => host.onAgentRequest('me', { kind: 'agent_request', requestId, prompt: 'go', viaAgent: false, channel: CHAT, urgent: false, plan: false } as BodyOf<'agent_request'>);

  void ask('r1');
  await vi.waitFor(() => expect(run).toBeDefined());
  await pass(20 * MIN); // half before midnight
  const answer = run!.askUser!({ kind: 'question', questions: [] });
  await pass(HOUR);
  await answer;
  run!.onFollowUps!((send = (f) => (followed.push(f), true)), false);
  run!.onWorking!(false);
  await pass(HOUR);
  void ask('r2');
  await vi.waitFor(() => expect(followed).toHaveLength(1));
  run!.onWorking!(true);
  followed[0]!.onStart?.();
  await pass(5 * MIN);
  followed[0]!.onDone('two');
  finish();
  await host.idle(CHAT);
  await pass(0);

  const on = (at: Date) => {
    const all = Object.values(stats.snapshot().days[statDay(at.getTime())] ?? {}).flatMap((agents) => Object.values(agents));
    return { minutes: Math.round(all.reduce((n, c) => n + (c.agentMs ?? 0), 0) / MIN), runs: all.reduce((n, c) => n + (c.runs ?? 0), 0) };
  };
  expect(on(new Date(2026, 5, 10))).toEqual({ minutes: 10, runs: 0 });
  expect(on(new Date(2026, 5, 11))).toEqual({ minutes: 15, runs: 2 });
  stats.stop();
});
