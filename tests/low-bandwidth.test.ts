import net from 'node:net';
import { describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput, FollowUp } from '../src/agent/types.js';
import { hadNoAnswer } from '../src/agent/runtime/codex/events.js';
import { AgentHost } from '../src/core/agent-host.js';
import { QuestionBroker } from '../src/core/questions.js';
import { type Handshake, SlowLink, handshake } from '../src/core/low-bandwidth/detector.js';
import { GhGate, changesGitHub } from '../src/core/low-bandwidth/gh-gate.js';
import { lastTokens } from '../src/core/low-bandwidth/large-chat.js';
import { whileWaiting } from '../src/core/low-bandwidth/run-slots.js';
import { Store, initialState } from '../src/core/store.js';
import { waitFor } from './helpers.js';

const ME = 'me';
const MINUTE = 60_000;

interface Run {
  readonly channel: string;
  readonly input: AgentRunInput;
  readonly end: (text: string) => void;
}

/** A host whose runs go on until the test ends them. */
function desk(opts: { readonly on?: boolean; readonly tokens?: Readonly<Record<string, number>> } = {}) {
  const store = new Store(initialState('room', 'auto'));
  store.dispatch({ type: 'low_bandwidth', on: opts.on ?? true });
  const runs: Run[] = [];
  const agent: AgentBackend = {
    run: (input) =>
      new Promise<string>((resolve, reject) => {
        input.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        runs.push({ channel: input.channel ?? '', input, end: resolve });
      }),
  };
  const questions = new QuestionBroker({ store, selfId: () => ME, send: () => true, timeoutMs: () => MINUTE, toast: () => undefined });
  const place = () => ({ cwd: process.cwd(), additionalDirectories: [], autoEdit: false, askOnly: { project: 'p' }, onSession: () => undefined });
  const host = new AgentHost({
    store,
    selfId: () => ME,
    // As the session does with what this computer's agent sends.
    send: (body) => {
      if (body.kind === 'agent_event') store.dispatch({ type: 'agent_event', owner: ME, requestId: body.requestId, requester: body.requester, event: body.event, text: body.text ?? '', ts: Date.now(), channel: body.channel ?? 'room', ...(body.slotWait ? { slotWait: body.slotWait } : {}) });
      return true;
    },
    agent: () => agent,
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => MINUTE,
    refreshUsage: async () => undefined,
    savedSize: async (channel) => opts.tokens?.[channel],
    workspaces: { place, refreshWorkspace: async () => undefined, inChannel: () => undefined, agentIn: () => undefined, manager: { list: [] } } as never,
  });
  const ask = (requestId: string, channel: string, yours = false): void => {
    if (yours) host.markYours(requestId);
    void host.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt: `do ${requestId}`, viaAgent: false, channel, urgent: false, plan: false });
  };
  const card = (requestId: string) => store.getState().log.filter((l) => l.type === 'agent').find((l) => l.requestId === requestId);
  const question = () => store.getState().questions[0];
  const answer = (label: string): void => {
    const q = question()!;
    questions.answer(q.qid, { kind: 'answers', answers: { [q.question.kind === 'question' ? (q.question.questions[0]?.question ?? '') : '']: label } });
  };
  return { store, host, runs, ask, card, question, answer };
}

describe('low-bandwidth mode: one agent at a time', () => {
  it('the next chat waits, and Start now goes past it', async () => {
    const t = desk();
    t.ask('a', 'ws:a');
    await waitFor(() => t.runs.length === 1);
    t.ask('b', 'ws:b');
    await waitFor(() => Boolean(t.card('b')?.slotWait));
    expect(t.runs).toHaveLength(1);
    t.host.promote('b');
    await waitFor(() => t.runs.length === 2);
    for (const r of t.runs) r.end('ok');
  });

  it('chats go in the order they came, also past one with more messages', async () => {
    const t = desk();
    t.ask('a1', 'ws:a');
    await waitFor(() => t.runs.length === 1);
    t.ask('b', 'ws:b');
    await waitFor(() => Boolean(t.card('b')?.slotWait));
    t.ask('a2', 'ws:a');
    t.runs[0]!.end('ok');
    await waitFor(() => t.runs.length === 2);
    expect(t.runs[1]!.channel).toBe('ws:b');
    t.runs[1]!.end('ok');
    await waitFor(() => t.runs.length === 3);
    t.runs[2]!.end('ok');
  });

  it('a turn that waits for a chat in line lets it run, and then goes on', async () => {
    const t = desk();
    t.ask('parent', 'ws:parent');
    await waitFor(() => t.runs.length === 1);
    t.ask('child', 'ws:child');
    // What a tool like wait_for_chat does inside the parent's run.
    const parent = t.runs[0]!;
    const asked = parent.input.askUser!({ kind: 'question', questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }] });
    await waitFor(() => t.runs.length === 2);
    t.runs[1]!.end('child done');
    t.answer('this one');
    expect((await asked).kind).toBe('answers');
    parent.end('parent done');
    await waitFor(() => t.card('parent')?.status === 'done' && t.card('child')?.status === 'done');
  });

  it('a tool call finds its own turn’s slot', async () => {
    const store = desk();
    let free = (): void => undefined;
    store.ask('a', 'ws:a');
    await waitFor(() => store.runs.length === 1);
    // Outside a turn a wait changes nothing: the next chat stays in line.
    const outside = whileWaiting(() => new Promise<void>((resolve) => (free = resolve)));
    store.ask('b', 'ws:b');
    await waitFor(() => Boolean(store.card('b')?.slotWait));
    free();
    await outside;
    store.runs[0]!.end('ok');
    await waitFor(() => store.runs.length === 2);
    store.runs[1]!.end('ok');
  });
});

describe('low-bandwidth mode: large chats', () => {
  it('the second one that retries goes back in line and still answers its request', async () => {
    const t = desk({ on: false, tokens: { 'ws:a': 500_000, 'ws:b': 500_000 } });
    t.ask('a', 'ws:a', true);
    // Sent by you: already on its way once, so it isn't asked about when it goes on.
    t.ask('b', 'ws:b', true);
    await waitFor(() => t.runs.length === 2);
    t.store.dispatch({ type: 'low_bandwidth', on: true });
    const [a, b] = [t.runs.find((r) => r.channel === 'ws:a')!, t.runs.find((r) => r.channel === 'ws:b')!];
    a.input.onConnectionRetry!();
    await new Promise((resolve) => setImmediate(resolve));
    b.input.onEvent('text', 'half way');
    b.input.onConnectionRetry!();
    await waitFor(() => b.input.signal.aborted && t.card('b')?.status === 'queued');
    expect(a.input.signal.aborted).toBe(false);
    a.end('a done');
    await waitFor(() => t.runs.length === 3);
    expect(t.runs[2]!.channel).toBe('ws:b');
    t.runs[2]!.end('b done');
    await waitFor(() => t.card('b')?.status === 'done');
    expect(t.card('a')?.status).toBe('done');
  });

  it('one with a tool running is never stopped', async () => {
    const t = desk({ on: false, tokens: { 'ws:a': 500_000, 'ws:b': 500_000 } });
    t.ask('a', 'ws:a');
    t.ask('b', 'ws:b');
    await waitFor(() => t.runs.length === 2);
    t.store.dispatch({ type: 'low_bandwidth', on: true });
    const [a, b] = [t.runs.find((r) => r.channel === 'ws:a')!, t.runs.find((r) => r.channel === 'ws:b')!];
    b.input.onEvent('sub', JSON.stringify({ id: 's1', phase: 'start', title: 'look' }));
    a.input.onConnectionRetry!();
    b.input.onConnectionRetry!();
    await new Promise((resolve) => setImmediate(resolve));
    expect(b.input.signal.aborted).toBe(false);
    a.end('ok');
    b.end('ok');
  });

  it('asks you once before a large chat goes, and nobody when nobody asked', async () => {
    const t = desk({ tokens: { 'ws:big': 480_000, 'ws:auto': 480_000, 'ws:small': 90_000 } });
    t.ask('auto', 'ws:auto');
    await waitFor(() => t.runs.length === 1);
    t.runs[0]!.end('ok');
    t.ask('small', 'ws:small', true);
    await waitFor(() => t.runs.length === 2);
    t.runs[1]!.end('ok');
    t.ask('big', 'ws:big', true);
    await waitFor(() => t.question() !== undefined);
    expect(t.runs).toHaveLength(2);
    t.answer('Send');
    await waitFor(() => t.runs.length === 3);
    t.runs[2]!.end('ok');
    t.ask('big2', 'ws:big', true);
    await waitFor(() => t.runs.length === 4);
    t.runs[3]!.end('ok');
  });

  it('a message for a run that only waits on a command waits for your word and its turn, like any other', async () => {
    const { host, runs, ask, card, question, answer } = desk({ tokens: { 'ws:big': 480_000 } });
    ask('first', 'ws:big', true);
    await waitFor(() => question() !== undefined);
    host.promote('first');
    await waitFor(() => runs.length === 1);
    const said: FollowUp[] = [];
    runs[0]!.input.onFollowUps?.((f) => (said.push(f), true), false);
    ask('other', 'ws:small', true);
    await waitFor(() => runs.length === 2);
    ask('second', 'ws:big', true);
    await waitFor(() => question() !== undefined);
    answer('Send');
    await waitFor(() => card('second')?.slotWait !== undefined);
    expect(said).toHaveLength(0);
    runs[1]!.end('ok');
    await waitFor(() => said.length === 1);
    // It has the slot until it answers.
    ask('third', 'ws:small');
    await waitFor(() => card('third')?.slotWait !== undefined);
    expect(runs).toHaveLength(2);
    said[0]!.onDone?.('ok');
    await waitFor(() => runs.length === 3);
    runs[0]!.end('ok');
    runs[2]!.end('ok');
    await waitFor(() => card('third')?.status === 'done');
  });

  it('in an open run, messages keep their order and one slot until the last one is answered', async () => {
    const { runs, ask, card } = desk();
    ask('first', 'ws:a');
    await waitFor(() => runs.length === 1);
    const said: string[] = [];
    const turns: FollowUp[] = [];
    let between = true;
    const steer = Object.assign((f: FollowUp) => (said.push(f.prompt), true), { status: () => ({ between, lastEventAt: Date.now() }) });
    runs[0]!.input.onSteer?.(steer);
    const send = (f: FollowUp): boolean => (said.push(f.prompt), turns.push(f), true);
    runs[0]!.input.onFollowUps?.(send, false);
    ask('other', 'ws:b');
    await waitFor(() => runs.length === 2);
    ask('m1', 'ws:a');
    await waitFor(() => card('m1')?.slotWait !== undefined);
    // Its command ended and woke the agent: the next message still goes after the one in line.
    between = false;
    ask('m2', 'ws:a');
    expect(said).toEqual([]);
    between = true;
    runs[1]!.end('ok');
    await waitFor(() => said.length === 2);
    expect(said.map((s) => s.includes('do m1'))).toEqual([true, false]);
    ask('third', 'ws:c');
    turns[0]!.onDone?.('ok');
    runs[0]!.input.onFollowUps?.(send, false);
    await waitFor(() => card('third')?.slotWait !== undefined);
    expect(runs).toHaveLength(2);
    turns[1]!.onDone?.('ok');
    await waitFor(() => runs.length === 3);
    runs[0]!.end('ok');
    runs[2]!.end('ok');
  });

  it('with the mode off, a message sent to wait for the run never joins it', async () => {
    const { host, runs, ask } = desk({ on: false });
    ask('first', 'ws:a');
    await waitFor(() => runs.length === 1);
    const said: string[] = [];
    const send = (f: FollowUp): boolean => (said.push(f.prompt), true);
    runs[0]!.input.onFollowUps?.(send, true);
    await (host as unknown as { acceptRequest(from: string, body: object, queueOnly: boolean): Promise<void> }).acceptRequest(ME, { kind: 'agent_request', requestId: 'later', prompt: 'do later', viaAgent: false, channel: 'ws:a', urgent: false, plan: false }, true);
    ask('now', 'ws:a');
    runs[0]!.input.onFollowUps?.(send, false);
    await waitFor(() => said.length === 1);
    expect(said[0]).toContain('do now');
    runs[0]!.end('ok');
    await waitFor(() => runs.length === 2);
    expect(runs[1]!.input.prompt).toContain('do later');
    runs[1]!.end('ok');
  });

  it('a message that waits for an open run starts the next one when that run ends first', async () => {
    const { runs, ask, card } = desk();
    ask('first', 'ws:a');
    await waitFor(() => runs.length === 1);
    runs[0]!.input.onFollowUps?.(() => true, false);
    ask('other', 'ws:b');
    await waitFor(() => runs.length === 2);
    ask('second', 'ws:a');
    await waitFor(() => card('second')?.slotWait !== undefined);
    runs[0]!.input.onFollowUps?.(undefined);
    runs[0]!.end('ok');
    runs[1]!.end('ok');
    await waitFor(() => runs.length === 3);
    expect(runs[2]!.channel).toBe('ws:a');
    runs[2]!.end('ok');
  });

  it('Not now said as the mode ends does not keep the message for ever', async () => {
    const { store, runs, ask, question, answer } = desk({ tokens: { 'ws:big': 480_000 } });
    ask('big', 'ws:big', true);
    await waitFor(() => question() !== undefined);
    store.dispatch({ type: 'low_bandwidth', on: false });
    answer('Not now');
    await waitFor(() => runs.length === 1);
    runs[0]!.end('ok');
  });

  it('Not now keeps the message, and Start now sends it', async () => {
    const t = desk({ tokens: { 'ws:big': 480_000 } });
    t.ask('big', 'ws:big', true);
    await waitFor(() => t.question() !== undefined);
    t.answer('Not now');
    await waitFor(() => t.card('big')?.status === 'queued');
    expect(t.runs).toHaveLength(0);
    t.host.promote('big');
    await waitFor(() => t.runs.length === 1);
    t.runs[0]!.end('ok');
  });

  it('new words for a message that goes on from where it was are a message of their own', async () => {
    const t = desk({ on: false, tokens: { 'ws:a': 500_000, 'ws:b': 500_000 } });
    t.ask('a', 'ws:a');
    t.ask('b', 'ws:b');
    await waitFor(() => t.runs.length === 2);
    t.store.dispatch({ type: 'low_bandwidth', on: true });
    const [a, b] = [t.runs.find((r) => r.channel === 'ws:a')!, t.runs.find((r) => r.channel === 'ws:b')!];
    a.input.onConnectionRetry!();
    await new Promise((resolve) => setImmediate(resolve));
    b.input.onConnectionRetry!();
    await waitFor(() => t.card('b')?.status === 'queued');
    expect(t.host.rewriteQueued('b', 'and also this')).toBe(false);
    a.end('ok');
    await waitFor(() => t.runs.length === 3);
    t.runs[2]!.end('ok');
  });

  it('Not now holds only that message: others go, and it goes when the mode ends', async () => {
    const t = desk({ tokens: { 'ws:big': 480_000 } });
    t.ask('big', 'ws:big', true);
    await waitFor(() => t.question() !== undefined);
    t.answer('Not now');
    t.ask('result', 'ws:big');
    await waitFor(() => t.runs.length === 1);
    expect(t.runs[0]!.input.prompt).toContain('do result');
    expect(t.question()).toBeUndefined();
    t.runs[0]!.end('ok');
    await waitFor(() => t.card('result')?.status === 'done');
    expect(t.runs).toHaveLength(1);
    t.store.dispatch({ type: 'low_bandwidth', on: false });
    await waitFor(() => t.runs.length === 2);
    expect(t.runs[1]!.input.prompt).toContain('do big');
    t.runs[1]!.end('ok');
  });

  it('takes the question back when its message is taken out of the line, or the mode ends', async () => {
    const t = desk({ tokens: { 'ws:big': 480_000 } });
    t.ask('big', 'ws:big', true);
    await waitFor(() => t.question() !== undefined);
    t.host.cancelQueued('big');
    await waitFor(() => t.question() === undefined);
    t.ask('big2', 'ws:big', true);
    await waitFor(() => t.question() !== undefined);
    t.store.dispatch({ type: 'low_bandwidth', on: false });
    await waitFor(() => t.runs.length === 1 && t.question() === undefined);
    t.runs[0]!.end('ok');
  });

  it('reads a chat’s size from the end of its file', () => {
    const claude = (n: number, side = false): string => JSON.stringify({ type: 'assistant', isSidechain: side, message: { usage: { input_tokens: 1, cache_read_input_tokens: n, output_tokens: 5 } } });
    expect(lastTokens(['{"cut', claude(100), claude(300_000), claude(7, true), ''])).toBe(300_001);
    expect(lastTokens([claude(300_000), JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 20_000 } })])).toBe(20_000);
    expect(lastTokens([JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 250_000 } } } })])).toBe(250_000);
  });

  it('knows a Codex retry with no answer from one GitHub-style refusal', () => {
    expect(hadNoAnswer({ responseStreamDisconnected: { httpStatusCode: null } })).toBe(true);
    expect(hadNoAnswer({ httpConnectionFailed: { httpStatusCode: 503 } })).toBe(false);
    expect(hadNoAnswer('serverOverloaded')).toBe(false);
  });
});

describe('low-bandwidth mode: on by itself', () => {
  function link(took: Handshake) {
    const store = new Store(initialState('room', 'auto'));
    const at = { now: 1_000_000, took, looks: 0 };
    const slow = new SlowLink({ store, now: () => at.now, handshake: async () => (at.looks++, at.took) });
    return { store, slow, at, on: () => store.getState().lowBandwidth };
  }

  it('needs trouble in two places and a slow handshake', async () => {
    const t = link(4_000);
    await t.slow.failed('ws:a');
    await t.slow.failed('ws:a');
    expect([t.on(), t.at.looks]).toEqual([false, 0]);
    t.at.now += 6 * MINUTE;
    await t.slow.failed('gh');
    expect(t.on()).toBe(false);
    await t.slow.failed('ws:a');
    expect(t.on()).toBe(true);
    t.slow.stop();
  });

  it('a network that lets nothing out directly says nothing about the link', async () => {
    // It takes the connection and never answers, as a firewall that drops what doesn't use its proxy.
    const server = net.createServer((socket) => socket.on('error', () => undefined));
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
    expect(await handshake('localhost', (server.address() as net.AddressInfo).port, 50)).toBe('none');
    server.close();
  });

  it('stays off when offline, on a good link, or set to Off', async () => {
    for (const took of ['none', 200] as const) {
      const t = link(took);
      await t.slow.failed('ws:a');
      await t.slow.failed('ws:b');
      expect(t.on()).toBe(false);
      t.at.took = 4_000;
      t.store.dispatch({ type: 'prefs', prefs: { lowBandwidth: 'off' } });
      await t.slow.failed('ws:b');
      expect(t.on()).toBe(false);
      t.slow.stop();
    }
  });

  it('goes off once the link is quiet and quick, waits longer the next time, and can be turned off for a time', async () => {
    const t = link(4_000);
    const fail = async (): Promise<void> => {
      await t.slow.failed('ws:a');
      await t.slow.failed('ws:b');
    };
    const later = async (minutes: number): Promise<void> => {
      t.at.now += minutes * MINUTE;
      await t.slow.tick();
    };
    await fail();
    await later(31);
    expect(t.on()).toBe(true);
    t.at.took = 100;
    await later(11);
    expect(t.on()).toBe(false);
    t.at.took = 4_000;
    await fail();
    t.at.took = 100;
    await later(31);
    expect(t.on()).toBe(true);
    t.store.dispatch({ type: 'prefs', prefs: { lowBandwidthOffUntil: t.at.now + 5 * MINUTE } });
    expect(t.on()).toBe(false);
    await later(6);
    expect(t.on()).toBe(true);
    await later(30);
    expect(t.on()).toBe(false);
    t.slow.stop();
  });
});

describe('low-bandwidth mode: gh calls', () => {
  it('go one at a time with changes first, and all go when it ends', async () => {
    const gate = new GhGate();
    let single = true;
    let trouble = 0;
    const options = { single: () => single, noAnswer: () => void trouble++ };
    gate.configure(options);
    const started: string[] = [];
    const ends = new Map<string, () => void>();
    const call = (...args: string[]): Promise<string> => gate.run(args, () => new Promise((resolve) => (started.push(args.join(' ')), ends.set(args.join(' '), () => resolve('')))));
    const all = [call('pr', 'view', '1'), call('pr', 'view', '2'), call('pr', 'view', '3'), call('pr', 'merge', '9'), call('pr', 'view', '4')];
    expect(started).toEqual(['pr view 1']);
    ends.get('pr view 1')!();
    await waitFor(() => started.length === 2);
    expect(started[1]).toBe('pr merge 9');
    ends.get('pr merge 9')!();
    await waitFor(() => started.length === 3);
    single = false;
    gate.configure(options);
    await waitFor(() => started.length === 5);
    for (const end of ends.values()) end();
    await Promise.all(all);
    await gate.run(['pr', 'view'], () => Promise.reject(new Error('net/http: TLS handshake timeout'))).catch(() => undefined);
    await gate.run(['pr', 'view'], () => Promise.reject(new Error('no pull requests found'))).catch(() => undefined);
    expect(trouble).toBe(1);
  });

  it('knows a change from a look', () => {
    expect(changesGitHub(['api', '-X', 'GET', 'search/issues'])).toBe(false);
    expect(changesGitHub(['api', '-X', 'POST', 'repos/o/r/issues/1/comments'])).toBe(true);
    expect(changesGitHub(['api', 'graphql', '-f', 'query=query($o: String!) { x }'])).toBe(false);
    expect(changesGitHub(['api', 'graphql', '-f', 'query=mutation { x }'])).toBe(true);
  });
});
