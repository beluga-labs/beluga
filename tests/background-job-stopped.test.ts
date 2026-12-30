import { describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost, stoppedByHandText, stoppedShellsText } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';
import { keptBashInput } from '../src/workspaces/test-procs.js';
import { SubAgentTracker } from '../src/agent/runtime/claude/subagents.js';
import { BackgroundStops } from '../src/agent/runtime/claude/live-run.js';
import { waitFor } from './helpers.js';

const ME = 'me';
const CHAT = 'ws:chat1';

describe('a test run marked to keep, in the background', () => {
  it('stays in Claude Code’s background, where its result comes back (B2-161)', () => {
    // Detached, a test run would be stopped at the run's end (never kept) and its result never come.
    for (const command of ['BELUGA_KEEP=1 npx vitest run', 'BELUGA_KEEP=1 npm test', 'BELUGA_KEEP=1 npm run test:e2e > out.log', 'BELUGA_KEEP=1 npx playwright test'])
      expect(keptBashInput('Bash', { command, run_in_background: true }, '/l.log'), command).toBeUndefined();
    // A server marked to keep is still detached.
    expect(keptBashInput('Bash', { command: 'BELUGA_KEEP=1 npm run dev', run_in_background: true }, '/l.log')).toMatchObject({ run_in_background: false });
  });
});

function setup(firstRun: (input: AgentRunInput) => void | Promise<void>) {
  const prompts: string[] = [];
  const agent: AgentBackend = {
    async run(input: AgentRunInput) {
      prompts.push(input.prompt);
      if (prompts.length === 1) await firstRun(input);
      return 'ok';
    },
  };
  const store = new Store({ ...initialState('room', 'auto'), selfId: ME });
  const h = new AgentHost({
    store,
    selfId: () => ME,
    // What the run says comes back as its card, as the session does it.
    send: ((body: { kind: string }) => {
      if (body.kind === 'agent_event') store.dispatch({ ...body, type: 'agent_event', owner: ME, ts: Date.now() } as never);
      return true;
    }) as never,
    agent: () => agent,
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
    workspaces: { place: (channel: string) => (channel === CHAT ? { cwd: '/p/chat1', additionalDirectories: [], autoEdit: true, onSession: () => undefined } : undefined), ensureLoaded: () => undefined, inChannel: () => undefined, agentIn: () => undefined, refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
  });
  const ask = (requestId: string, prompt: string, urgent = false) => h.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt, viaAgent: false, channel: CHAT, urgent, plan: false });
  return { h, store, prompts, ask };
}

/** A run's time limit stopped a background command (B2-161): the chat sees it, and the agent hears it next turn. */
describe('a background command the run’s time limit stopped', () => {
  it('tells the agent in its next turn, once', async () => {
    // The first run closes at its limit with the full check still running.
    const t = setup((input) => input.onShellsStopped?.(['Full board check']));
    await t.ask('r1', 'run the full check');
    await t.h.idle(CHAT);
    await t.ask('r2', 'huh');
    await t.ask('r3', 'and now?');
    await waitFor(() => t.prompts.length === 3);
    await t.h.idle(CHAT);
    expect(t.prompts[0]).not.toContain('Beluga stopped');
    expect(t.prompts[1]).toContain(stoppedShellsText(['Full board check']));
    expect(t.prompts[1]).toContain('huh');
    expect(t.prompts[2]).not.toContain('Beluga stopped');
  });
});

/** What Claude Code says of two commands left in the background (its real messages, cut to the parts read here). */
const started = (id: string, description: string) => ({ subtype: 'task_started', task_id: id, tool_use_id: `call-${id}`, description, is_backgrounded: true });
const ended = (id: string, status: string) => ({ subtype: 'task_updated', task_id: id, patch: { status } });

describe('stopping one background command by hand', () => {
  function live(stopTask: (id: string) => Promise<void>) {
    const tracker = new SubAgentTracker();
    const stops = new BackgroundStops(stopTask, (row) => tracker.taskOf(row));
    tracker.task(started('t1', 'Dev server'));
    tracker.task(started('t2', 'Full tests'));
    const says = (msg: Parameters<SubAgentTracker['task']>[0]) => {
      const events = tracker.task(msg);
      stops.observe(events);
      return events;
    };
    return { tracker, stops, says };
  }

  it('stops that one only, and a second click does nothing', async () => {
    const asked: string[] = [];
    const t = live(async (id) => void asked.push(id));
    const first = t.stops.stop('call-t1');
    expect(await t.stops.stop('call-t1')).toBe(false);
    expect(t.says(ended('t1', 'killed'))).toMatchObject([{ id: 'call-t1', phase: 'done', stopped: true }]);
    expect(await first).toBe(true);
    expect(await t.stops.stop('call-t1')).toBe(false);
    expect(asked).toEqual(['t1']);
    expect(t.tracker.taskOf('call-t2')).toBe('t2');
  });

  it('is not a stop when the command ended by itself just then', async () => {
    const t = live(async () => undefined);
    const stop = t.stops.stop('call-t1');
    t.says(ended('t1', 'completed'));
    expect(await stop).toBe(false);
  });

  it('fails when the agent refuses, and can be tried again', async () => {
    let refuse = true;
    const t = live(async () => {
      if (refuse) throw new Error('no');
    });
    await expect(t.stops.stop('call-t1')).rejects.toThrow('no');
    refuse = false;
    const again = t.stops.stop('call-t1');
    t.says(ended('t1', 'killed'));
    expect(await again).toBe(true);
  });

  it('tells the agent in its next turn that you stopped it, once, while the run goes on', async () => {
    let end: () => void = () => undefined;
    const steered: string[] = [];
    const t = setup(async (input) => {
      input.onEvent('sub', JSON.stringify({ id: 'call-t1', phase: 'start', title: 'Dev server', kind: 'background', canStop: true }));
      const running = new Set(['call-t1']);
      input.onSteer?.(Object.assign((f: { prompt: string }) => steered.push(f.prompt) > 0, { status: () => ({ between: false, lastEventAt: Date.now() }), cancel: async () => true, stopBackground: async (id: string) => running.delete(id) }));
      await new Promise<void>((resolve) => (end = resolve));
      input.onSteer?.(undefined);
    });
    void t.ask('r1', 'start the server');
    await waitFor(() => t.store.getState().log.some((l) => l.type === 'agent' && l.subagents.length === 1));
    expect(await t.h.stopBackground(CHAT, 'call-t1')).toEqual({ stopped: true });
    expect(await t.h.stopBackground(CHAT, 'call-t1')).toEqual({ stopped: false });
    expect(await t.h.stopBackground('ws:other', 'call-t1')).toEqual({ stopped: false });
    expect(t.h.runningIn(CHAT)).toBe(true);
    // Told with a message you take back before the agent reads it: it goes with the next one instead.
    await t.ask('r1b', 'never mind', true);
    expect(steered[0]).toContain(stoppedByHandText('Dev server'));
    expect(await t.h.cancelSteer('r1b')).toMatchObject({ cancelled: true });
    end();
    await t.h.idle(CHAT);
    expect(await t.h.stopBackground(CHAT, 'call-t1')).toEqual({ stopped: false });
    await t.ask('r2', 'huh');
    await t.ask('r3', 'and now?');
    await waitFor(() => t.prompts.length === 3);
    expect(t.prompts[1]).toContain(stoppedByHandText('Dev server'));
    expect(t.prompts[2]).not.toContain(stoppedByHandText('Dev server'));
  });
});
