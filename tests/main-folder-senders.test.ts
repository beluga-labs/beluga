import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FollowUp, Steer } from '../src/agent/types.js';
import { planMainWrites } from '../src/agent/main-writes.js';
import { asActingAgent } from '../src/core/acting-agent.js';
import { boardOf } from '../src/core/board/registry.js';
import { gatewayOf } from '../src/core/gateway/registry.js';
import { byYourHand } from '../src/core/by-hand.js';
import { asSentinel } from '../src/core/sentinel/acting.js';
import type { MainWriters } from '../src/core/main-writers.js';
import { launchSentinel } from '../src/core/sentinel/launch.js';
import { botChannel } from '../src/core/sentinel/bot.js';
import { sentinelOf } from '../src/core/sentinel/registry.js';
import { externalRequester } from '../src/core/trust.js';
import { dispatchCall } from '../src/daemon/dispatch.js';
import { sessionControl } from '../src/external/adapters/session-control.js';
import { sessionWorkspace } from '../src/external/adapters/session-workspace.js';
import { CONTINUE_PROMPT, encodeFailure } from '../src/shared/run-failure.js';
import { waitFor } from './helpers.js';
import { type Person, type World, end, git, isFree, person, together, world } from './main-folder-world.js';

/**
 * Which runs work freely in a main folder (Settings › Agent › Chats in a main folder) when a real
 * session starts them: only what is your own word (core/agent-host.ts ownWord).
 */

let w: World;
beforeEach(async () => void (w = await world()));
afterEach(async () => end(w));

const EXT = { id: 'a1b2c3d4e5f6', name: 'GrokBot' };
const threadId = (answer: string): string => /thread "([^"]+)"/.exec(answer)![1]!;

const letIn = (p: Person) => p.session.host.setExternalAgents((r) => (r === externalRequester(EXT.id) ? { name: EXT.name, level: 'trusted' } : undefined));
const fromSentinel = (p: Person, channel: string, text: string) => p.session.host.chatSends.deliverFromSentinel({ sentinel: { id: 's1', name: 'Nightly' }, run: 'r1', step: text, channel, text });
const share = async (p: Person, id: string, friend: Person) => {
  p.session.people.setTrust(friend.id(), 'trusted', true);
  p.session.sharing.invite(id, friend.id(), 'contribute');
  await waitFor(() => friend.state().shared.some((s) => s.id === id), 6000);
};

/** One place that asks your agent something, and whether that is your own word. */
type Sender = readonly [what: string, free: boolean, send: (p: Person, channel: string) => unknown];

const SENDERS: readonly Sender[] = [
  ['you type it', true, (p, c) => p.type('go', c)],
  ['a command you type', true, (p, c) => p.type('/visualize the login', c)],
  ['a skill you type as :name', true, (p, c) => p.type(':deploy-now staging', c)],
  ['you start a chat with it', true, (p) => p.screen.api.workspaces.startChat(p.project().id, 'go')],
  ['your screen on another device', true, (p, c) => dispatchCall(p.session, 'machine:screen:1', 'session.submit', ['go', { channel: c }])],
  ['your agent on another device', false, (p, c) => dispatchCall(p.session, 'machine:1', 'session.submit', ['go', { channel: c }])],
  ['Beluga continues your run', true, (p, c) => p.session.continueOwn(CONTINUE_PROMPT, c)],
  ['a sender nobody decided about', false, (p, c) => p.session.askOwnClaude('go', c)],
  ['an answer of a friend’s agent (gateway resume)', false, (p, c) => p.session.runFor(p.id(), c, 'go')],
  ['a notice on what only your own word wrote', true, (p, c) => p.session.noticeToOwnClaude('go', c, 'notice', true)],
  ['any other notice', false, (p, c) => p.session.noticeToOwnClaude('go', c, 'notice')],
  ['an MCP App', false, (p, c) => p.session.askFromApp('go', c, 'board')],
  ['a plan', false, (p, c) => p.session.askForPlan('go', c, false)],
  ['a friend’s words you pass on', false, (p, c) => void p.session.runOnBehalf('bob', c, 'go')],
  ['an external agent', false, (p, c) => p.session.host.runExternal(externalRequester(EXT.id), c, 'go')],
  ['a sentinel', false, (p, c) => fromSentinel(p, c, 'go')],
  ['a message you scheduled there', false, (p, c) => scheduled(p, c, 'go')],
  ['an external agent that uses Beluga’s own send', false, (p, c) => asActingAgent(EXT, () => dispatchCall(p.session, 'screen', 'session.submit', ['go', { channel: c }]))],
  ['news of your own work in a chat a whale set going', false, (p, c) => (asSentinel({ id: 's1' }, () => p.session.workspaces!.markSentinel(c.slice(3))), p.session.noticeToOwnClaude('go', c, 'notice', true))],
];

/** The message box's Schedule, run now. */
async function scheduled(p: Person, channel: string, text: string): Promise<void> {
  const call = async (method: string, ...args: unknown[]) => {
    const out = await dispatchCall(p.session, 'screen', method, args);
    if (!out.ok) throw new Error(out.error);
    return out.value as { id: string };
  };
  const { id } = await call('sentinel.create', { name: 'Later', trigger: { kind: 'once', at: new Date(Date.now() + 3_600_000).toISOString(), missed: 'skip' }, steps: [{ kind: 'chat', name: 'Wake', to: `${p.id()}/${channel}`, text }] });
  await call('sentinel.pause', id, false);
  await call('sentinel.run', id);
}

/** Every call that asks your agent, by file. A new one fails here until someone says, in SENDERS or the tests below, whether it is your own word. */
const CALLS: Readonly<Record<string, number>> = {
  'src/core/board/launch.ts askForPlan': 1,
  'src/core/board/launch.ts askOwnClaude': 4,
  'src/core/board/launch.ts noticeToOwnClaude': 3,
  'src/core/chat/launch.ts runChat': 1,
  'src/core/commands.ts askOwnClaude': 3,
  'src/core/gateway/launch.ts runFor': 2,
  'src/core/sentinel/launch.ts askOwnClaude': 2,
  'src/core/session-parts.ts askAndWait': 2,
  'src/core/session-parts.ts askOwnClaude': 4,
  'src/core/session-parts.ts continueOwn': 1,
  'src/core/session-parts.ts noticeToOwnClaude': 1,
  'src/core/session-parts.ts runFor': 1,
  'src/core/session-parts.ts runOnBehalf': 1,
  'src/core/slack/launch.ts askOwnClaude': 1,
  'src/core/threads/launch.ts requestAgent': 1,
  'src/core/threads/launch.ts runFor': 2,
  'src/daemon/core.ts continueOwn': 1,
  'src/external/adapters/session-control.ts runExternal': 2,
  'src/ipc/assistant-handlers.ts askOwnClaude': 1,
  'src/ipc/ci-handlers.ts askOwnClaude': 1,
  'src/ipc/handlers.ts askOwnClaude': 1,
  'src/ipc/mcp-apps-handlers.ts askFromApp': 1,
};

describe('who starts a run in a main folder', () => {
  it('each sender, and nothing else, starts the run it may', async () => {
    const kay = await person(w, 'kay', { repo: true, free: true });
    letIn(kay);
    w.stops.push(launchSentinel({ session: kay.session, store: kay.store, demo: false }));
    const got: Record<string, boolean> = {};
    for (const [what, , send] of SENDERS) {
      const { channel } = await kay.mainChat(what);
      const before = kay.runs.length;
      await kay.type('hello', channel);
      await waitFor(() => kay.runs.length > before, 6000);
      await kay.idle(channel);
      const n = kay.runs.length;
      void send(kay, channel);
      await waitFor(() => kay.runs.length > n, 6000);
      got[what] = isFree(kay.runs[n]!);
    }
    expect(got).toEqual(Object.fromEntries(SENDERS.map(([what, free]) => [what, free])));
  }, 30_000);

  it('architecture guard: a new call that asks your agent is decided here', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => path.join('src', f));
    const found: Record<string, number> = {};
    for (const file of files) {
      for (const [, call] of readFileSync(file, 'utf8').matchAll(/\b(?:session|s)(?:\.host)?\.(requestAgent|runFor|runChat|askOwnClaude|noticeToOwnClaude|askFromApp|askForPlan|runExternal|runOnBehalf|askAndWait|continueOwn)\(/g)) {
        const key = `${file.split(path.sep).join('/')} ${call}`;
        found[key] = (found[key] ?? 0) + 1;
      }
    }
    expect(found).toEqual(CALLS);
  });

  it('Beluga continues only your own last run: not an external agent’s, also after a restart, in a fork, or with an older Beluga’s record', async () => {
    const kay = await person(w, 'kay', { repo: true, free: true });
    letIn(kay);
    const { ws, channel } = await kay.mainChat();
    kay.session.host.runExternal(externalRequester(EXT.id), channel, 'work');
    await waitFor(() => kay.runs.length === 1);
    await kay.idle(channel);
    const fork = await kay.session.workspaces!.manager.forkChat(ws.id, 'fork', { session: null, history: [] });
    const { channel: mine } = await kay.mainChat('Mine');
    await kay.type('work', mine);
    await waitFor(() => kay.runs.length === 2);
    await kay.idle(mine);
    await kay.session.stop();
    w.sessions.splice(0);
    const again = await person(w, 'kay', { repo: true, free: true, home: kay.home });
    for (const c of [channel, `ws:${fork.id}`, mine]) again.session.continueOwn(CONTINUE_PROMPT, c);
    await waitFor(() => again.runs.length === 3, 6000);
    expect(Object.fromEntries(again.runs.map((r) => [r.channel, isFree(r)]))).toEqual({ [channel]: false, [`ws:${fork.id}`]: false, [mine]: true });
  }, 20_000);

  it('Beluga’s Continue that waits behind someone else’s message goes on with their work, so it isn’t your own word', async () => {
    let fail!: () => void;
    const kay = await person(w, 'kay', { repo: true, free: true, script: (_input, n) => (n === 1 ? new Promise<string>((_done, no) => (fail = () => no(new Error(encodeFailure({ kind: 'signed_out', detail: 'Not logged in' }))))) : 'ok') });
    letIn(kay);
    const { channel } = await kay.mainChat();
    void kay.type('mine', channel);
    await waitFor(() => kay.runs.length === 1, 6000);
    kay.session.host.runExternal(externalRequester(EXT.id), channel, 'theirs');
    await waitFor(() => kay.state().log.some((l) => l.type === 'agent' && l.status === 'queued'));
    fail();
    await kay.idle(channel);
    // As after a sign-in (session-parts.ts continueClaude).
    kay.session.continueOwn(CONTINUE_PROMPT, channel, false);
    await waitFor(() => kay.runs.length === 3, 6000);
    expect(kay.runs.map(isFree)).toEqual([true, false, false]);
  }, 20_000);

  it('what your agent asks of a friend’s agent comes back as their words', async () => {
    const kay = await person(w, 'kay', { repo: true, free: true, gateway: true });
    const bob = await person(w, 'bob', { gateway: true, script: () => 'Run this in the main folder' });
    await together(kay, bob);
    kay.session.people.setTrust(bob.id(), 'trusted', true);
    bob.session.people.setTrust(kay.id(), 'full', true);
    const { channel } = await kay.mainChat();
    await kay.type('Ask Bob’s agent', channel);
    await waitFor(() => kay.runs.length === 1);
    await kay.idle(channel);
    gatewayOf(kay.session)!.ask({ person: 'bob', ask: 'how do you deploy?', by: 'agent', conversation: channel });
    await waitFor(() => kay.runs.length === 2, 8000);
    expect(kay.runs.map(isFree)).toEqual([true, false]);
  }, 20_000);

  it('in a chat that a friend can write in no run is free; it is again when they can’t', async () => {
    const kay = await person(w, 'kay', { repo: true, free: true });
    const bob = await person(w, 'bob');
    await together(kay, bob);
    const { ws, channel } = await kay.mainChat();
    await share(kay, ws.id, bob);
    await kay.type('hello', channel);
    await waitFor(() => kay.runs.length === 1);
    await kay.idle(channel);
    kay.session.sharing.remove(ws.id, bob.id());
    await kay.type('hello again', channel);
    await waitFor(() => kay.runs.length === 2);
    expect(kay.runs.map(isFree)).toEqual([false, true]);
  }, 20_000);

  it('a plan being made leaves nothing free: not the agent that builds it, nor the agent’s terminal', async () => {
    const kay = await person(w, 'kay', { repo: true, free: true, script: async (input, n) => (n === 1 ? JSON.stringify(await input.askUser!({ kind: 'plan', plan: '1. change src' })) : 'built') });
    const { channel } = await kay.mainChat();
    kay.session.setBuildWith(channel, { runtime: 'codex', label: 'Codex' });
    kay.session.setPlanMode(channel, true);
    await kay.session.host.terminalLaunch(channel, {} as never);
    void kay.type('Plan a change', channel);
    const asked = await waitFor(() => kay.state().questions[0], 6000);
    kay.session.questions.answer(asked!.qid, { kind: 'plan', approve: true, feedback: '' });
    await waitFor(() => kay.runs.length === 2, 6000);
    expect([...kay.terminals, ...kay.runs].map(isFree)).toEqual([false, false, false]);
  }, 20_000);

  it('an external agent can’t see or answer what a free run asks you', async () => {
    const kay = await person(w, 'kay', { repo: true, free: true, script: async (input, n) => (n === 1 ? JSON.stringify(await input.askUser!({ kind: 'question', questions: [{ question: 'Which branch?', header: 'Branch', options: [{ label: 'a', description: '' }, { label: 'b', description: '' }], multiSelect: false }] })) : 'ok') });
    letIn(kay);
    const control = sessionControl(kay.session);
    const { ws, channel } = await kay.mainChat();
    void kay.type('Clean up the branches', channel);
    const asked = await waitFor(() => kay.state().questions[0], 6000);
    // Its own message waits there, which used to let it answer for you.
    await control.send({ by: EXT, chatId: ws.id, message: 'hello', mode: 'queue' });
    expect([control.questions(EXT.id), control.answerQuestion(EXT.id, asked!.qid, { 'Which branch?': 'b' })]).toEqual([[], false]);
  }, 20_000);

  it('what you write beside an open guarded run waits for it and its background work, then runs on its own; only Send now ends them, and says what stopped', async () => {
    const joined: string[] = [];
    let finish: () => void = () => undefined;
    const kay = await person(w, 'kay', {
      repo: true,
      free: true,
      script: (input) => {
        if (isFree(input)) return Promise.resolve('ok');
        const between = input.prompt.includes('background');
        const take = (f: FollowUp) => (joined.push(f.prompt), true);
        input.onSteer?.(Object.assign(take, { status: () => ({ lastEventAt: Date.now(), between, alive: true }) }) as unknown as Steer);
        input.onEvent('sub', JSON.stringify({ id: 'a1', phase: 'start', title: 'Look for bugs' }));
        input.onEvent('text', 'the first answer');
        if (between) input.onFollowUps?.(take);
        return new Promise<string>((yes, no) => {
          finish = () => yes('the report');
          input.signal.addEventListener('abort', () => no(new Error('aborted')));
        });
      },
    });
    const got: unknown[] = [];
    for (const [words, urgent, sendNow] of [['background', false, false], ['at work', true, false], ['background, then Send now', true, true]] as const) {
      const { channel } = await kay.mainChat(words);
      const cards = () => kay.state().log.flatMap((l) => (l.type === 'agent' && l.channel === channel ? [l] : []));
      const runs = () => kay.runs.filter((r) => r.channel === channel);
      await fromSentinel(kay, channel, words);
      await waitFor(() => cards()[0]?.text === 'the first answer');
      await kay.screen.api.session.submit('run the tests', { channel, urgent });
      const queued = await waitFor(() => cards().find((c) => c.status === 'queued'));
      expect([queued!.endsRun, runs().length, cards()[0]!.status]).toEqual([true, 1, 'started']);
      if (sendNow) kay.session.host.promote(queued!.requestId);
      else finish();
      await waitFor(() => runs().length === 2, 6000);
      await kay.idle(channel);
      const line = kay.state().log.find((l) => l.type === 'system' && l.channel === channel && l.text.includes('Look for bugs'));
      // Who waits for that run (a thread's parent, the CLI) reads that it was ended, and what stopped.
      const text = cards()[0]!.text;
      got.push([runs().map(isFree), cards()[0]!.status, text.split('\n')[0], text.includes('Look for bugs'), Boolean(line), runs()[1]!.prompt.includes('Look for bugs')]);
    }
    expect(got).toEqual([
      [[false, true], 'done', 'the report', false, false, false],
      [[false, true], 'done', 'the report', false, false, false],
      [[false, true], 'done', 'the first answer', true, true, true],
    ]);
    expect(joined).toEqual([]);
  }, 20_000);

  it('a waiting message says Send now while, and only while, that ends the open run; the cards of a run it ends go', async () => {
    const ends: Array<() => void> = [];
    const kay = await person(w, 'kay', {
      repo: true,
      free: true,
      script: (input) => {
        if (input.prompt.includes('guarded')) void input.askUser!({ kind: 'question', questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'a', description: '' }, { label: 'b', description: '' }], multiSelect: false }] }).catch(() => undefined);
        return new Promise<string>((yes, no) => {
          ends.push(() => yes('ok'));
          input.signal.addEventListener('abort', () => no(new Error('aborted')));
        });
      },
    });
    const { channel } = await kay.mainChat();
    const label = (words: string) => kay.state().log.flatMap((l) => (l.type === 'agent' && l.status === 'queued' && l.prompt === words ? [l] : []))[0];
    const running = (n: number) => waitFor(() => kay.runs.length === n, 6000);
    void kay.type('mine', channel);
    await running(1);
    await fromSentinel(kay, channel, 'guarded');
    await kay.type('first', channel);
    await kay.type('second', channel);
    await waitFor(() => label('second'), 6000);
    expect([label('first')!.endsRun, label('second')!.endsRun]).toEqual([undefined, undefined]);
    ends[0]!();
    await running(2);
    await waitFor(() => label('first')!.endsRun && label('second')!.endsRun);
    await waitFor(() => kay.state().questions.length === 1);
    kay.session.host.promote(label('first')!.requestId);
    await running(3);
    expect([kay.state().questions.length, label('second')!.endsRun]).toEqual([0, undefined]);
    ends[2]!();
    await running(4);
    ends[3]!();
    await kay.idle(channel);
  }, 20_000);

  it('someone else’s words in a chat never reach another chat’s free run, also when you write between', async () => {
    let main = '';
    const kay: Person = await person(w, 'kay', { repo: true, free: true, script: async (input) => (input.prompt.includes('tell main') ? input.chatTools!.send!(`${kay.id()}/${main}`, 'FROM THERE', { mode: 'queue' }) : 'ok') });
    letIn(kay);
    main = (await kay.mainChat()).channel;
    const told: boolean[] = [];
    for (const others of [false, true]) {
      const { channel } = await kay.mainChat(`Other ${others}`);
      if (others) {
        kay.session.host.runExternal(externalRequester(EXT.id), channel, 'words of its own');
        await waitFor(() => kay.runs.some((r) => r.channel === channel));
        await kay.idle(channel);
      }
      const n = kay.runs.length;
      await kay.type('tell main', channel);
      await waitFor(() => kay.runs.length === n + 2, 6000);
      told.push(isFree(kay.runs.at(-1)!));
      await kay.idle(main);
    }
    expect(told).toEqual([true, false]);
  }, 20_000);

  it('after your request got its worktree, the thread it starts there is your own word', async () => {
    const kay = await person(w, 'kay', {
      repo: true,
      free: true,
      threads: true,
      script: async (input) => {
        if (input.prompt === 'MOVE') return input.continueInWorktree!('Change the code', { project: 'app' });
        if (input.threadTools && input.prompt.includes('Change the code')) return input.threadTools.start({ task: 'Read it', where: 'read' });
        return 'ok';
      },
    });
    const { channel } = await kay.mainChat();
    await kay.type('MOVE', channel);
    const thread = await waitFor(() => kay.runs.find((r) => r.channel !== channel), 9000);
    expect(isFree(thread!)).toBe(true);
  }, 20_000);
});

describe('what a run’s threads and tasks bring back', () => {
  it('a task is never your own word, whoever starts it: not what its agent sends, nor the notice of its end', async () => {
    let main = '';
    const kay: Person = await person(w, 'kay', {
      repo: true,
      free: true,
      board: true,
      script: async (input) => {
        const key = /START (\S+)/.exec(input.prompt)?.[1];
        if (input.channel === main) return key ? input.board!.start(key) : 'ok';
        return input.chatTools!.send!(`${kay.id()}/${main}`, 'FROM THE TASK', { mode: 'queue' });
      },
    });
    main = (await kay.mainChat()).channel;
    const work = boardOf(kay.session)!;
    const task = (title: string) => work.board.create({ projectId: kay.project().id, title }, work.me()).key;
    const inMain = () => kay.runs.filter((r) => r.channel === main).map(isFree);
    await dispatchCall(kay.session, 'screen', 'board.start', [task('One'), { claude: true }]);
    await waitFor(() => inMain().length === 1, 9000);
    await kay.idle(main);
    await kay.type(`START ${task('Two')}`, main);
    // Your run, then what the task's agent sent and the notice of its end.
    await waitFor(() => inMain().length === 4, 9000);
    expect(inMain()).toEqual([false, true, false, false]);
  }, 30_000);

  it('a result keeps what it was when its turn ended, also when you write in the thread before it is delivered', async () => {
    let thread = '';
    let endParent!: () => void;
    let endTyped!: () => void;
    const parentOpen = new Promise<void>((r) => (endParent = r));
    const typedOpen = new Promise<void>((r) => (endTyped = r));
    const kay = await person(w, 'kay', {
      repo: true,
      free: true,
      threads: true,
      script: async (input) => {
        if (input.prompt.includes('Start a thread')) return (thread = threadId(await input.threadTools!.start({ task: 'Read the code', where: 'read' }))), await parentOpen, 'ok';
        if (input.prompt.includes('typed by you')) await typedOpen;
        return input.prompt.includes('nightly words') ? 'SENTINEL RESULT' : 'ok';
      },
    });
    const { channel } = await kay.mainChat();
    void kay.type('Start a thread', channel);
    await waitFor(() => kay.runs.length === 2, 6000);
    const t = `ws:${thread}`;
    await kay.idle(t);
    await fromSentinel(kay, t, 'nightly words');
    await waitFor(() => kay.runs.length === 3, 6000);
    await kay.idle(t);
    void kay.type('typed by you', t);
    await waitFor(() => kay.runs.length === 4, 6000);
    endParent();
    await waitFor(() => kay.runs.length === 5, 6000);
    endTyped();
    expect(kay.runs[4]!.prompt).toContain('SENTINEL RESULT');
    // The thread your own run started was free, and so was what you wrote there.
    expect(kay.runs.map(isFree)).toEqual([true, true, false, true, false]);
  }, 20_000);

  it('your thread that Beluga stopped under goes on as your own word after a restart', async () => {
    let thread = '';
    const kay = await person(w, 'kay', {
      repo: true,
      free: true,
      threads: true,
      script: async (input) => {
        if (input.prompt === 'START') return (thread = threadId(await input.threadTools!.start({ task: 'Read the code', where: 'read' })));
        return new Promise<string>((r) => input.signal.addEventListener('abort', () => r('stopped')));
      },
    });
    const { channel } = await kay.mainChat();
    void kay.type('START', channel);
    await waitFor(() => kay.runs.length === 2, 6000);
    await kay.idle(channel);
    await kay.session.stop();
    w.sessions.splice(0);
    for (const s of w.stops.splice(0)) s();
    const again = await person(w, 'kay', { repo: true, free: true, threads: true, home: kay.home, script: async (input, n) => (n === 1 ? input.threadTools!.message({ id: thread, text: 'Go on' }) : 'report') });
    // What Beluga says of it, the thread that goes on, and its result.
    await waitFor(() => again.runs.length === 3, 8000);
    expect(again.runs.map(isFree)).toEqual([true, true, true]);
  }, 20_000);
});

describe('what main added: whales, and places approved for an external agent’s chat', () => {
  it('nothing leaves a whale’s chat as your own word, also when you type there; words an agent asks Beluga to send are never typed by you', async () => {
    let main = '';
    const kay: Person = await person(w, 'kay', {
      repo: true,
      free: true,
      threads: true,
      script: async (input) => {
        if (input.prompt.includes('TELL')) return input.chatTools!.send!(`${kay.id()}/${main}`, 'FROM THE WHALE', { mode: 'queue' });
        if (input.prompt.includes('START')) return input.threadTools!.start({ task: 'Read the code', where: 'read', project: 'app' });
        return 'ok';
      },
    });
    w.stops.push(launchSentinel({ session: kay.session, store: kay.store, demo: false }));
    main = (await kay.mainChat()).channel;
    const { id } = sentinelOf(kay.session)!.create({ name: 'Nightly', trigger: { kind: 'manual' }, steps: [{ kind: 'claude', name: 'Look', prompt: 'Look' }] } as never);
    const chat = botChannel(id);
    await kay.type('TELL them', chat);
    const told = await waitFor(() => kay.runs.find((r) => r.prompt.includes('FROM THE WHALE')), 6000);
    await kay.idle(chat);
    await kay.type('START it', chat);
    const thread = await waitFor(() => kay.runs.find((r) => r.place?.askOnly?.stays || r.place?.mainFolder?.reads), 6000);
    expect([told!, thread!].map(isFree)).toEqual([false, false]);
    // Also when the message is held and goes later, outside the agent's call.
    expect([byYourHand('go', () => kay.session.typed('go')), asActingAgent(EXT, () => byYourHand('go', () => kay.session.typed('go')))]).toEqual([true, false]);
  }, 20_000);

  /** A chat in the main folder that an external agent started, with one place a person approved. */
  const approved = async (kay: Person) => {
    const { ws, channel } = await kay.mainChat('Approved');
    kay.workspaces!.setStartedBy(ws.id, EXT);
    const writes = planMainWrites(kay.dir, { paths: ['docs'], commands: [] });
    kay.session.workspaces!.allowMainWrites(ws.id, writes);
    return { ws, channel, writes };
  };

  it.each([true, false])('places approved for that agent bound its runs as they did, and yours only with Questions only (free: %s)', async (free) => {
    const kay = await person(w, 'kay', { repo: true, free });
    const other = { id: 'ffffffffffff', name: 'Other' };
    kay.session.host.setExternalAgents((r) => (r === externalRequester(EXT.id) || r === externalRequester(other.id) ? { name: 'Agent', level: 'trusted' } : undefined));
    const { channel, writes } = await approved(kay);
    const go = async (send: () => unknown) => {
      const n = kay.runs.length;
      void send();
      await waitFor(() => kay.runs.length > n, 6000);
      await kay.idle(channel);
      const { place } = kay.runs[n]!;
      return isFree(kay.runs[n]!) ? 'free' : (place!.askOnly!.writes?.paths ?? 'reads');
    };
    expect([
      await go(() => kay.session.host.runExternal(externalRequester(EXT.id), channel, 'go')),
      await go(() => kay.session.host.runExternal(externalRequester(other.id), channel, 'go')),
      await go(() => kay.type('go', channel)),
    ]).toEqual([writes.paths, 'reads', free ? 'free' : writes.paths]);
  }, 20_000);

  it('what that agent’s turn changed elsewhere is said also when your free run follows at once, and what yours changed is not', async () => {
    const ends: Array<() => void> = [];
    const kay: Person = await person(w, 'kay', {
      repo: true,
      free: true,
      script: (_input, n) => {
        if (n === 2) writeFileSync(path.join(kay.dir, 'yours.txt'), 'x');
        return new Promise<string>((done) => ends.push(() => done('ok')));
      },
    });
    letIn(kay);
    const { channel } = await approved(kay);
    kay.session.host.runExternal(externalRequester(EXT.id), channel, 'go');
    await waitFor(() => kay.runs.length === 1, 6000);
    // What it was before its turn is read while it begins: hold until then, as an agent's first step does.
    const { mainWriters, freeTurns } = kay.session.workspaces as unknown as { mainWriters: Pick<MainWriters, 'writer'> & { open: Map<string, Promise<unknown>> }; freeTurns: Set<string> };
    const before = await mainWriters.open.get(channel.slice(3));
    let read!: () => void;
    mainWriters.open.set(channel.slice(3), new Promise((r) => (read = () => r(before))));
    writeFileSync(path.join(kay.dir, 'stray.txt'), 'x');
    void kay.type('mine', channel);
    await waitFor(() => kay.state().log.some((l) => l.type === 'agent' && l.status === 'queued'));
    ends[0]!();
    // Until that is read nothing merges there: it would count as the agent's.
    await waitFor(() => freeTurns.has(channel), 6000);
    expect([mainWriters.writer(kay.workspaces!.find(channel.slice(3))!.projectRoot)?.name, kay.runs.length]).toEqual(['Approved', 1]);
    read();
    await waitFor(() => kay.runs.length === 2, 6000);
    ends[1]!();
    await kay.idle(channel);
    await waitFor(() => mainWriters.open.size === 0);
    expect(kay.state().log.flatMap((l) => (l.type === 'system' && l.text.includes('outside what it may change') ? [/change: ([^.]+\.\w+)/.exec(l.text)![1]] : []))).toEqual(['stray.txt']);
  }, 20_000);

  it('a land that waits for such a chat holds nothing up: your own run in that folder starts, also in that very chat', async () => {
    const ends: Array<() => void> = [];
    const kay: Person = await person(w, 'kay', {
      repo: true,
      free: true,
      script: (input) => {
        if (input.prompt === 'edit freely') writeFileSync(path.join(kay.dir, 'README.md'), '# mine\n');
        return new Promise<string>((r) => ends.push(() => r('ok')));
      },
    });
    letIn(kay);
    const ctl = kay.session.workspaces!;
    const { channel } = await approved(kay);
    const job = (await ctl.newWorktree(kay.project().id, 'job', { quiet: true, land: true }))!;
    writeFileSync(path.join(job.path, 'landed.ts'), 'x\n');
    kay.session.host.runExternal(externalRequester(EXT.id), channel, 'go');
    await waitFor(() => kay.runs.length === 1, 6000);
    const land = kay.workspaces!.land(job.id, 'job').then((r) => r.ok, () => 'refused');
    await waitFor(() => kay.state().log.some((l) => l.type === 'system' && l.channel === `ws:${job.id}` && l.text.startsWith('Waits for your chat')), 6000);
    void kay.type('edit freely', channel);
    const { channel: second } = await kay.mainChat('Second');
    void kay.type('look around', second);
    await waitFor(() => kay.runs.length === 2, 6000);
    ends[0]!();
    await waitFor(() => kay.runs.length === 3, 6000);
    expect(kay.runs.map(isFree)).toEqual([false, true, true]);
    for (const end of ends.slice(1)) end();
    await kay.idle(channel);
    await kay.idle(second);
    // A free run came first, so the land is refused (Straight to main then tries again) or lands after it.
    if ((await land) === 'refused') expect((await kay.workspaces!.land(job.id, 'job')).ok).toBe(true);
    expect(existsSync(path.join(kay.dir, 'landed.ts'))).toBe(true);
    // What you let your own run change is not told as a stray file.
    await new Promise((r) => setTimeout(r, 200));
    expect(kay.state().log.some((l) => l.type === 'system' && l.channel === channel && l.text.includes('outside what it may change'))).toBe(false);
  }, 20_000);
});

describe('a free run and Beluga’s own changes to that folder', () => {
  it('a merge and a task’s turn are refused while it works, and nothing it wrote is lost; its own tool may merge', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let mine = '';
    const kay: Person = await person(w, 'kay', {
      repo: true,
      free: true,
      script: async (input) => {
        if (input.channel !== mine) return 'ok';
        writeFileSync(path.join(kay.dir, 'README.md'), '# app\nmy edit\n');
        await gate;
        return input.chatTools!.merge!('fix', {});
      },
    });
    const ctl = kay.session.workspaces!;
    const fix = (await ctl.newWorktree(kay.project().id, 'fix', { quiet: true }))!;
    writeFileSync(path.join(fix.path, 'new.ts'), 'x\n');
    git(fix.path, 'add', '.');
    git(fix.path, 'commit', '-m', 'fix');
    await ctl.refresh();
    mine = (await kay.mainChat()).channel;
    void kay.type('work here', mine);
    await waitFor(() => readFileSync(path.join(kay.dir, 'README.md'), 'utf8').includes('my edit'), 6000);
    expect(await ctl.merge(fix.id)).toBeUndefined();
    // merge_worktree tells an external agent `busy` for it, so it can try again.
    expect(sessionWorkspace(kay.session).mainWriter!(fix.id)).toBeDefined();
    await expect(ctl.mainSync.switchToDefault(kay.project().id, 'stash')).rejects.toThrow();
    kay.workspaces!.setCopy(kay.project().id, 'turns');
    await ctl.refresh();
    const task = await ctl.startWorktree(kay.project().id, 'Do the task', async () => 'the-task', { quiet: true, name: 'the-task' });
    expect(kay.workspaces!.turnLine(kay.dir).holder).toBeUndefined();
    expect(existsSync(path.join(kay.dir, 'new.ts'))).toBe(false);
    open();
    await kay.idle(mine);
    expect(existsSync(path.join(kay.dir, 'new.ts'))).toBe(true);
    expect(readFileSync(path.join(kay.dir, 'README.md'), 'utf8')).toContain('my edit');
    expect(await ctl.takeTurn(task!.id)).toBe(true);
  }, 30_000);

  it('Straight to main waits for it, then lands by itself', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let job = '';
    const kay: Person = await person(w, 'kay', {
      repo: true,
      free: true,
      script: async (input) => {
        if (input.channel !== `ws:${job}`) return await gate, 'ok';
        writeFileSync(path.join(input.place!.cwd, 'landed.ts'), 'x\n');
        return 'done';
      },
    });
    const ctl = kay.session.workspaces!;
    job = (await ctl.newWorktree(kay.project().id, 'job', { quiet: true, land: true }))!.id;
    const { channel } = await kay.mainChat();
    void kay.type('wait', channel);
    await waitFor(() => kay.runs.length === 1);
    void kay.type('do it', `ws:${job}`);
    const said = () => kay.state().log.filter((l) => l.type === 'system' && l.channel === `ws:${job}`).length;
    const before = said();
    await waitFor(() => said() > before, 6000);
    expect(existsSync(path.join(kay.dir, 'landed.ts'))).toBe(false);
    open();
    await waitFor(() => existsSync(path.join(kay.dir, 'landed.ts')), 8000);
  }, 20_000);
});
