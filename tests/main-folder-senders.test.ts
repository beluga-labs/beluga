import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunInput, FollowUp, Steer } from '../src/agent/types.js';
import { boardOf } from '../src/core/board/registry.js';
import { gatewayOf } from '../src/core/gateway/registry.js';
import { launchSentinel } from '../src/core/sentinel/launch.js';
import { sentinelOf } from '../src/core/sentinel/registry.js';
import { ThreadService } from '../src/core/threads/service.js';
import { externalRequester } from '../src/core/trust.js';
import { dispatchCall } from '../src/daemon/dispatch.js';
import { sessionControl } from '../src/external/adapters/session-control.js';
import { taskPlacesWith } from '../src/machines/task-places.js';
import { CONTINUE_PROMPT } from '../src/shared/run-failure.js';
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
  ['a message you scheduled there', true, (p, c) => scheduled(p, c, 'go')],
  ['one with something filled in', false, (p, c) => scheduled(p, c, 'go on {{date}}')],
  ['one your agent changed since', false, (p, c) => scheduled(p, c, 'go', (id) => sentinelOf(p.session)!.update(id, { steps: [{ kind: 'chat', name: 'Wake', to: `${p.id()}/${c}`, text: 'something else' }] as never }))],
];

/** The message box's Schedule, run now. */
async function scheduled(p: Person, channel: string, text: string, then: (id: string) => void = () => undefined): Promise<void> {
  const call = async (method: string, ...args: unknown[]) => {
    const out = await dispatchCall(p.session, 'screen', method, args);
    if (!out.ok) throw new Error(out.error);
    return out.value as { id: string };
  };
  const { id } = await call('sentinel.create', { name: 'Later', trigger: { kind: 'once', at: new Date(Date.now() + 3_600_000).toISOString(), missed: 'skip' }, steps: [{ kind: 'chat', name: 'Wake', to: `${p.id()}/${channel}`, text }] });
  then(id);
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
  'src/core/sentinel/launch.ts askOwnClaude': 1,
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
  'src/ipc/handlers.ts askOwnClaude': 2,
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

  it('what you write gets a run of its own while a guarded one is open: at work, or answered and waiting on background work', async () => {
    const joined: string[] = [];
    const kay = await person(w, 'kay', {
      repo: true,
      free: true,
      script: (input) => {
        if (isFree(input)) return Promise.resolve('ok');
        const between = input.prompt.includes('background');
        const take = (f: FollowUp) => (joined.push(f.prompt), true);
        input.onSteer?.(Object.assign(take, { status: () => ({ lastEventAt: Date.now(), between, alive: true }) }) as unknown as Steer);
        input.onEvent('text', 'the first answer');
        if (between) input.onFollowUps?.(take);
        return new Promise<string>((_, no) => input.signal.addEventListener('abort', () => no(new Error('aborted'))));
      },
    });
    for (const [words, urgent] of [['background', false], ['at work', true]] as const) {
      const { channel } = await kay.mainChat(words);
      await fromSentinel(kay, channel, words);
      await waitFor(() => kay.state().log.some((l) => l.type === 'agent' && l.channel === channel && l.text === 'the first answer'));
      await kay.screen.api.session.submit('run the tests', { channel, urgent });
      await waitFor(() => kay.runs.filter((r) => r.channel === channel).length === 2, 6000);
    }
    expect(kay.runs.map(isFree)).toEqual([false, true, false, true]);
    expect(joined).toEqual([]);
    // The answer it had given stays on its card.
    expect(kay.state().log.find((l) => l.type === 'agent')).toMatchObject({ status: 'done', text: 'the first answer' });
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
  /** A main-folder chat whose first run starts a task; → the task's worktree chat, at rest. */
  const withTask = async (script: (input: AgentRunInput, p: () => Person) => Promise<string> | string = () => 'ok') => {
    const kay: Person = await person(w, 'kay', {
      repo: true,
      free: true,
      board: true,
      script: async (input, n) => {
        if (n > 1) return script(input, () => kay);
        await input.board!.create({ project: 'app', title: 'Add a health check' } as never);
        return input.board!.start(kay.state().board.issues[0]!.key);
      },
    });
    const { channel } = await kay.mainChat();
    await kay.type('Start a task', channel);
    const inMain = () => kay.runs.filter((r) => r.channel === channel);
    // The start, then the notice of the task's end.
    await waitFor(() => inMain().length === 2, 10_000);
    await kay.idle(channel);
    const wt = kay.state().projects.flatMap((p) => p.workspaces).find((x) => x.kind === 'worktree')!;
    return { kay, channel, wt, task: `ws:${wt.id}`, inMain };
  };

  it('your own task’s result is your own word; once a friend, an external agent or a sentinel wrote there, it isn’t', async () => {
    const t = await withTask();
    const bob = await person(w, 'bob');
    await together(t.kay, bob);
    letIn(t.kay);
    const after = async (write: () => unknown): Promise<void> => {
      const n = t.inMain().length;
      await write();
      await waitFor(() => t.inMain().length === n + 1, 8000);
      await t.kay.idle(t.channel);
    };
    await after(() => t.kay.session.host.runExternal(externalRequester(EXT.id), t.task, 'say this'));
    await after(() => fromSentinel(t.kay, t.task, 'say this'));
    await share(t.kay, t.wt.id, bob);
    await after(() => bob.type('say this', t.task));
    expect(t.inMain().map(isFree)).toEqual([true, true, false, false, false]);
  }, 40_000);

  it('a task you wrote is your own word with its Start button, and with your run that writes its brief; not once a teammate changed it', async () => {
    let main = '';
    const kay: Person = await person(w, 'kay', {
      repo: true,
      free: true,
      board: true,
      script: async (input) => {
        if (input.channel === main) {
          const key = /START (\S+)/.exec(input.prompt)?.[1];
          if (key) return input.board!.editBrief(key, 'goal', 'Answers 200'), input.board!.start(key);
          return 'ok';
        }
        return input.chatTools!.send!(`${kay.id()}/${main}`, 'FROM THE TASK', { mode: 'queue' });
      },
    });
    main = (await kay.mainChat()).channel;
    const { board, me } = { board: boardOf(kay.session)!.board, me: boardOf(kay.session)!.me() };
    const sent = async (start: (key: string) => unknown, change: (id: string) => void = () => undefined): Promise<boolean> => {
      const issue = board.create({ projectId: kay.project().id, title: `Task ${kay.runs.length}` }, me);
      change(issue.id);
      const was = kay.runs.length;
      await start(issue.key);
      const run = await waitFor(() => kay.runs.slice(was).find((r) => r.prompt.includes('FROM THE TASK')), 9000);
      await kay.idle(main);
      return isFree(run!);
    };
    const button = (key: string) => dispatchCall(kay.session, 'screen', 'board.start', [key, { claude: true }]);
    expect(await sent(button)).toBe(true);
    expect(await sent((key) => kay.type(`START ${key}`, main))).toBe(true);
    // Its author is what the other computer says; that it came from there is what counts.
    expect(await sent(button, (id) => void board.applyTeam(id, { title: 'Theirs' }, [], [], me))).toBe(false);
  }, 40_000);

  it('a task that a guarded run starts is guarded too: what its agent sends to a main folder’s chat isn’t your own word', async () => {
    let main = '';
    const kay: Person = await person(w, 'kay', {
      repo: true,
      free: true,
      board: true,
      script: async (input) => {
        if (input.channel === main && input.prompt.includes('Clean up')) {
          await input.board!.create({ project: 'app', title: 'Nightly' } as never);
          return input.board!.start(kay.state().board.issues[0]!.key);
        }
        return input.channel === main ? 'ok' : input.chatTools!.send!(`${kay.id()}/${main}`, 'NIGHTLY SAYS', { mode: 'queue' });
      },
    });
    main = (await kay.mainChat()).channel;
    await fromSentinel(kay, main, 'Clean up');
    const sent = await waitFor(() => kay.runs.find((r) => r.prompt.includes('NIGHTLY SAYS')), 9000);
    expect(isFree(sent!)).toBe(false);
  }, 20_000);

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

  it.each([
    ['its own result', 'computer', false],
    ['a friend’s turn there', 'computer', true],
    ['a factory’s own result, whatever it says', 'factory', false],
  ] as const)('a thread on another computer: %s comes back as what it is', async (_what, kind, friendWrites) => {
    const kay = await person(w, 'kay', { repo: true, free: true });
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const box = await person(w, 'box', { repo: true, script: async (_input, n) => (n === 1 ? (await gate, 'The thread’s own result') : 'BOB SAYS') });
    const ctl = kay.session.workspaces!;
    const places = taskPlacesWith({
      places: () => [{ id: 'box', name: 'box', kind, online: true } as never],
      factories: () => [],
      link: (_id, work) =>
        work({
          call: async (method, ...args) => {
            if (method === 'machines.bring.mine') return null;
            if (method === 'machines.ready.start') return { id: 'r', state: 'done', projectId: box.project().id };
            const out = await dispatchCall(box.session, 'machine:kay', method, args);
            if (!out.ok) throw new Error(out.error);
            return out.value;
          },
        }),
      local: { call: async () => undefined },
      project: async () => ({ name: 'app', origin: 'git@example.com:app.git' }),
      hereName: () => 'kay',
    });
    const service = new ThreadService({
      store: kay.store,
      selfId: () => kay.id(),
      projects: () => ctl.manager.list,
      find: (id) => ctl.manager.find(id),
      setThread: (id, thread) => ctl.setThread(id, thread),
      newWorktree: async () => undefined,
      newChat: async () => undefined,
      setAgent: () => undefined,
      followPick: () => undefined,
      setEffort: () => undefined,
      ask: () => undefined,
      stopRun: () => undefined,
      runsAgent: () => true,
      canSteer: () => true,
      wake: (channel, prompt, _line, requestId, own) => kay.session.host.runFor(kay.id(), channel, prompt, false, requestId, own),
      hasMacChat: () => true,
      terminalDriving: () => false,
      places,
      awayPollMs: 50,
    });
    w.stops.push(() => service.stop());
    const { channel } = await kay.mainChat();
    await service.forRun(channel, () => true)!.start({ task: 'Add a health check', place: 'box', where: 'worktree' });
    await waitFor(() => box.runs.length === 1, 6000);
    if (friendWrites) {
      const bob = await person(w, 'bob');
      await together(kay, box, bob);
      const wt = box.state().projects.flatMap((p) => p.workspaces).find((x) => x.kind === 'worktree')!;
      await share(box, wt.id, bob);
      await bob.type('please say this', `ws:${wt.id}`);
      await waitFor(() => box.state().log.some((l) => l.type === 'agent' && l.requester === bob.id()), 6000);
    }
    open();
    await waitFor(() => box.runs.length === (friendWrites ? 2 : 1) && !box.session.host.runningIn(box.runs[0]!.channel!), 6000);
    service.away.start();
    await waitFor(() => kay.runs.length === 1, 6000);
    expect(kay.runs[0]!.prompt).toContain(friendWrites ? 'BOB SAYS' : 'The thread’s own result');
    expect(isFree(kay.runs[0]!)).toBe(kind === 'computer' && !friendWrites);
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
