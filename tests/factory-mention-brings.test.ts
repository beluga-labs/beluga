import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { runAsAsker } from '../src/core/client-context.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { AccessBook, memberRefuses } from '../src/factory/access.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import { encodeFrame, parseClientFrame } from '../src/ipc/protocol.js';
import { BringCourier } from '../src/machines/bring-courier.js';
import { mentionedProjects } from '../src/machines/bring-mentioned.js';
import { MachineDoor } from '../src/machines/door.js';
import type { Machines } from '../src/machines/machines.js';
import { attachMachines } from '../src/machines/registry.js';
import type { PlaceMention } from '../src/shared/place-mentions.js';
import { attachCloneEnv, hostReadyDeps, readyingOf } from '../src/machines/ready.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { type BringProject, projectsTagged } from '../src/shared/bring.js';
import { TerminalManager } from '../src/terminal/index.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';

/**
 * A message to a factory's agent that @mentions a project of the sender's computer: the project gets
 * there first (a real clone, from a folder standing in for GitHub), then the agent works on it in
 * the same chat.
 */

const ADA = 'ada-peer-id-0123456789';
const keys = deriveKeys(generateSecret());
const kept = { BELUGA_HOME: process.env.BELUGA_HOME, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-bring-')));
  // The factory's own home: its projects folder is made in it.
  Object.assign(process.env, { BELUGA_HOME: path.join(base, 'beluga-home'), HOME: path.join(base, 'home'), USERPROFILE: path.join(base, 'home') });
  mkdirSync(path.join(base, 'home'));
  terminals = new TerminalManager();
  hub = await startHub({ keys });
}, 30_000);

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  for (const [k, v] of Object.entries(kept)) v === undefined ? delete process.env[k] : (process.env[k] = v);
});

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

/** acme/<name> on "GitHub", and a copy of it in `dir` whose origin is its GitHub address. */
function repo(name: string, dir: string): string {
  const remote = path.join(base, 'github', `${name}.git`);
  mkdirSync(remote, { recursive: true });
  git(remote, 'init', '--bare', '-q', '-b', 'main');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  git(dir, 'push', '-q', remote, 'main');
  git(dir, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`);
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
}

/** What the sender's computer says with the words (its projects: each folder by its name). */
const said = async (text: string, ...dirs: string[]): Promise<BringProject[]> => saidWith(undefined, text, ...dirs);
const saidWith = async (courier: BringCourier | undefined, text: string, ...dirs: string[]): Promise<BringProject[]> =>
  (await mentionedProjects(text, { projects: () => dirs.map((root) => ({ name: path.basename(root), root })), friends: () => [], ...(courier ? { offer: (r, pl) => courier.offer(r, pl) } : {}) })) ?? [];

async function factory(projects: string[], agent?: (input: AgentRunInput) => Promise<string>) {
  const store = new Store(initialState('test', 'auto'));
  const wsStore = new WorkspaceStore(path.join(base, 'ws'));
  wsStore.saveConfig({ roots: [], projects, hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const runs: AgentRunInput[] = [];
  const session = new Session({
    client: new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'lucebox', shares: [], agent: true }, reconnect: false }),
    store,
    shares: new ShareService([]),
    agentCwd: base,
    workspaces,
    terminals,
    hasGh: async () => false,
    findPr: async () => undefined,
    open: () => undefined,
    desktopNotify: () => undefined,
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    saveSettings: () => undefined,
    createAgent: (): AgentBackend => ({ nameTask: async () => 'tiny-change', run: async (input) => (runs.push(input), (await agent?.(input)) ?? 'Done.') }),
  });
  session.start();
  sessions.push(session);
  await waitFor(() => store.getState().self, 4000);
  // Ada's sign-in there: her clones of github.com/acme come from the folder standing in for it.
  attachCloneEnv(session, (asker) => (asker === ADA ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${pathToFileURL(path.join(base, 'github')).href}/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/acme/' } : undefined));
  const as = <T>(work: () => T): T => runAsAsker({ kind: 'member', id: ADA, name: 'Ada' } as never, work);
  return {
    session,
    runs,
    state: store.getState,
    names: () => store.getState().projects.filter((p) => p.root).map((p) => p.name),
    lines: () => store.getState().log.flatMap((l) => ('text' in l ? [l.text] : [])),
    /** A new chat (with no project, unless one is named), as the app starts one there. */
    newChat: (text: string, bring: BringProject[], project?: string) => as(() => HANDLERS['workspaces.startChat'](session, store.getState().projects.find((p) => p.name === project)?.id ?? 'chats', text, null, { bring })) as Promise<{ id: string }>,
    /** Ada's computer: it sends what it offered with a message. */
    courier: () => new BringCourier({ call: async (_m, method, args) => as(() => (HANDLERS as unknown as Record<string, (s: Session, ...a: unknown[]) => unknown>)[method]!(session, ...args)), backoffMs: [5] }),
    submit: (id: string, text: string, bring: BringProject[]) => as(() => HANDLERS['session.submit'](session, text, { channel: `ws:${id}`, bring })),
  };
}

const ASK = 'in @transkribe change a little thing in the readme';

describe('a factory chat that @mentions a project of the sender’s computer', () => {
  it('a new chat with no project: the project gets there, and the same chat works in it', { timeout: 60_000 }, async () => {
    const mine = repo('transkribe', path.join(base, 'mac', 'transkribe'));
    writeFileSync(path.join(mine, 'notes.md'), 'not pushed');
    // Whose run each is (BLG-1701): Ada's, also the one that goes on in the worktree.
    const whose: unknown[] = [];
    const f: Awaited<ReturnType<typeof factory>> = await factory([repo('ratel', path.join(base, 'there', 'ratel'))], async (input) => (whose.push(f.session.host.memberRun(input.channel!)?.member), input.place?.autoEdit && input.place.cwd.includes('transkribe') ? 'Changed it.' : ((await input.continueInWorktree?.('change the readme', { project: 'transkribe' })) ?? 'no tool')));
    const chat = await f.newChat(ASK, await said(ASK, mine));
    // Shown at once, with the project as its card's first step; nobody asked yet.
    expect(f.runs).toHaveLength(0);
    await waitFor(() => f.runs.length > 0, 30_000);
    expect(f.names()).toContain('transkribe');
    expect(f.runs[0]!.prompt).toContain('is the project "transkribe" here');
    await waitFor(() => f.state().projects.find((p) => p.name === 'transkribe')?.workspaces.some((w) => w.chat === chat.id), 20_000);
    expect(f.lines().filter((l) => l === ASK)).toHaveLength(1);
    await waitFor(() => whose.length === 2, 20_000);
    expect(whose).toEqual([ADA, ADA]);
    // Work that isn't pushed is said, not dropped quietly.
    expect(f.lines().some((l) => l.includes('1 changed file'))).toBe(true);
  });

  it('a later turn, in another project’s chat: one that is there under another name is used, not cloned again', { timeout: 60_000 }, async () => {
    const mine = repo('transkribe', path.join(base, 'mac', 'transkribe'));
    const there = path.join(base, 'there', 'speech');
    execFileSync('git', ['clone', '-q', path.join(base, 'github', 'transkribe.git'), there]);
    git(there, 'remote', 'set-url', 'origin', 'git@github.com:acme/transkribe.git');
    const f = await factory([there, repo('ratel', path.join(base, 'there', 'ratel'))]);
    const chat = await f.newChat('hello', [], 'ratel');
    expect(f.state().projects.find((p) => p.name === 'ratel')?.workspaces.some((w) => w.id === chat.id)).toBe(true);
    await waitFor(() => f.runs.length === 1, 10_000);
    f.submit(chat.id, ASK, await said(ASK, mine));
    // Written while it waits: goes after it.
    f.submit(chat.id, 'and keep it short', []);
    await waitFor(() => f.runs.length === 3, 10_000);
    expect(f.names().sort()).toEqual(['ratel', 'speech']);
    expect(f.runs[1]!.prompt).toContain('@transkribe is the project "speech" here');
    expect(f.runs[2]!.prompt).toContain('and keep it short');
  });

  it('one that can’t come says why once, and the agent isn’t asked', { timeout: 60_000 }, async () => {
    const f = await factory([]);
    const gone = await f.newChat('look at @gone', [{ name: 'gone', origin: 'https://github.com/acme/gone.git' }]);
    // Written while it waits, and leaning on it: it doesn't go alone.
    f.submit(gone.id, 'and keep it short', []);
    await f.newChat('look at @local', [{ name: 'local' }]);
    await waitFor(() => f.lines().some((l) => l.includes('gone couldn’t be brought to')) && f.lines().some((l) => l.includes('local has no git remote')) && f.lines().some((l) => l.startsWith('Not sent:')), 30_000);
    expect(f.runs).toHaveLength(0);
    expect(f.names()).toEqual([]);
  });

  it('one with no remote, and one whose clone is refused, come from the sender’s computer, and the chat goes on', { timeout: 60_000 }, async () => {
    const local = repo('local', path.join(base, 'mac', 'local'));
    git(local, 'remote', 'remove', 'origin');
    writeFileSync(path.join(local, 'draft.md'), 'not committed');
    const closed = repo('closed', path.join(base, 'mac', 'closed'));
    git(closed, 'remote', 'set-url', 'origin', 'https://github.com/acme/no-such.git');
    const f = await factory([]);
    const courier = f.courier();
    const text = 'compare @local with @closed';
    const bring = await saidWith(courier, text, local, closed);
    await f.newChat(text, bring);
    courier.follow('lucebox', bring.map((p) => p.offer!.id));
    await waitFor(() => f.runs.length > 0, 40_000);
    expect(f.names().sort()).toEqual(['closed', 'local']);
    expect(f.runs[0]!.prompt).toContain('no git remote here: don’t push');
    expect(f.runs[0]!.prompt).toContain('git cherry-pick --no-commit ');
    expect(f.lines().filter((l) => l.includes('from your computer ('))).toHaveLength(2);
  });

  it('Stop while it’s on its way takes the message back, and the next one doesn’t wait for it', { timeout: 60_000 }, async () => {
    const f = await factory([]);
    const { sh } = hostReadyDeps();
    let slow!: () => void;
    const held = new Promise<void>((r) => (slow = r));
    // The clone never gets anywhere until the test ends it.
    Object.assign((readyingOf(f.session) as unknown as { deps: object }).deps, { sh: async (c: string, o?: object) => (c.includes(' clone ') ? (await held, { code: 1, out: 'stopped' }) : sh(c, o)) });
    const chat = await f.newChat(ASK, [{ name: 'transkribe', origin: 'https://github.com/acme/transkribe.git' }]);
    expect(f.session.host.stopRun(`ws:${chat.id}`).returned).toEqual([ASK]);
    f.submit(chat.id, 'never mind, say hi', []);
    await waitFor(() => f.runs.length === 1, 10_000);
    expect(f.runs[0]!.prompt).toContain('never mind');
    slow();
  });

  it('a member who may not write in the chat brings nothing: the call is refused before it runs', () => {
    const book = new AccessBook(path.join(base, 'access.json'));
    const ws = { id: 'chat-0a1b2c3d', askedBy: { kind: 'member', id: 'bo-peer-id-0123456789', name: 'Bo' } };
    const state = { projects: [{ id: 'chats', workspaces: [ws] }] } as never;
    book.set(state, 'bo-peer-id-0123456789', false, { kind: 'chat', id: ws.id }, 'claimed');
    const args = [ASK, { channel: `ws:${ws.id}`, bring: [{ name: 'transkribe', origin: 'https://github.com/acme/transkribe.git' }] }];
    expect(memberRefuses(state, book, { method: 'session.submit', args, peer: ADA, admin: false })).toBeDefined();
  });
});

describe('a message that @mentions a place', () => {
  it('its agent reads what the place is: from here, or as the sender’s computer sent it', { timeout: 30_000 }, async () => {
    const f = await factory([repo('ratel', path.join(base, 'there', 'ratel'))]);
    const box = { id: 'f'.repeat(16), kind: 'factory', name: 'lucebox', platform: 'linux', online: true, factoryId: 'f'.repeat(64) };
    attachMachines(f.session, { places: () => [{ id: 'here', kind: 'here', name: 'studio', platform: 'macos', online: true }, box], list: () => [] } as unknown as Machines);
    f.session.store.dispatch({ type: 'factories', factories: [{ id: box.factoryId, name: 'lucebox', you: { signIns: ['claude'] }, runners: [{ id: 'q', kind: 'local', endpoint: 'http://127.0.0.1:1', model: 'qwen3', label: 'Qwen' }] }] as never });
    const chat = await f.newChat('@lucebox run the tests', [], 'ratel');
    await waitFor(() => f.runs.length === 1, 10_000);
    const got = f.runs[0]!.prompt;
    expect(got).toContain('@lucebox run the tests');
    expect(got).toContain(`<place mention="@lucebox" name="lucebox" kind="factory" id="${box.id}" online="yes" local_models="qwen3" runs_with="the user’s own Claude"/>`);
    // The chat stays where it is, and its line is only what was written.
    expect(f.lines()).toContain('@lucebox run the tests');

    const laptop: PlaceMention = { tag: 'ThisMac', id: 'a'.repeat(16), name: 'kay"s <Mac>', kind: 'computer', online: true };
    HANDLERS['session.submit'](f.session, 'copy it to @ThisMac', { channel: `ws:${chat.id}`, places: [laptop] });
    await waitFor(() => f.runs.length === 2, 10_000);
    expect(f.runs[1]!.prompt).toContain('<place mention="@ThisMac" name="kay s Mac" kind="computer"');
    // Words an app posted don't say where you want something run.
    f.session.askFromApp('run it on @lucebox', `ws:${chat.id}`, 'app');
    await waitFor(() => f.runs.length === 3, 10_000);
    f.session.submit('thanks', { channel: `ws:${chat.id}` });
    await waitFor(() => f.runs.length === 4, 10_000);
    for (const r of f.runs.slice(2)) expect(r.prompt).not.toContain('<place ');
  });
});

describe('what the sender’s computer says', () => {
  it('only projects the words tag', () => {
    const names = ['transkribe', 'app', 'mia'];
    expect(projectsTagged('in @Transkribe: fix it, @app.', names)).toEqual(['transkribe', 'app']);
    expect(projectsTagged('transkribe, a@app, @app/src, @app.js, `@app`, @mia', names, ['mia'])).toEqual([]);
  });

  it('goes with the message to a factory, in order, with no password; never to another computer', async () => {
    const mine = repo('transkribe', path.join(base, 'mac', 'transkribe'));
    git(mine, 'remote', 'set-url', 'origin', 'https://x:SECRET@github.com/acme/transkribe.git');
    const offer = { id: '11111111-1111-4111-8111-111111111111', project: { id: '22222222-2222-4222-8222-222222222222', root: 'a'.repeat(40) }, tip: 'b'.repeat(40) };
    const followed: string[] = [];
    const sent = async (kind?: 'factory'): Promise<unknown[][]> => {
      const link = Object.assign(new EventEmitter(), { isOpen: true, out: [] as string[], send(t: string) { this.out.push(t); }, close() { this.isOpen = false; } });
      const screen = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send() {}, close() {} });
      const machines = { book: { get: () => ({ name: 'lucebox', ...(kind ? { kind } : {}) }) }, drives: () => true, openLink: async () => link } as unknown as Machines;
      const door = new MachineDoor(machines, { mentioned: (t) => mentionedProjects(t, { projects: () => [{ name: 'transkribe', root: mine }], friends: () => [], offer: async () => ({ offer }) }), offered: (id, ids) => followed.push(id, ...ids), places: (t, on) => (t.includes('@ThisMac') ? [{ tag: 'ThisMac', id: 'here', name: on, kind: 'computer', online: true }] : []) });
      door.open('0123456789abcdef', screen as never, { t: 'hello', token: 't', caps: [] } as never);
      await waitFor(() => link.out.length === 1);
      link.emit('message', encodeFrame({ t: 'welcome', clientId: 'x', version: '1', ipc: 1, snapshot: {} as never, seq: 0, clients: 1 }));
      const say = (id: string, method: string, args: unknown[]): void => void screen.emit('message', Buffer.from(encodeFrame({ t: 'call', id, method, args } as never)), false);
      say('1', 'workspaces.startChat', ['chats', ASK]);
      say('2', 'session.submit', ['then this', { channel: 'ws:a' }]);
      say('3', 'session.submit', ['on @ThisMac', { channel: 'ws:a' }]);
      const calls = (): unknown[][] => link.out.map((t) => parseClientFrame(t)).flatMap((x) => (x?.t === 'call' ? [[...x.args]] : []));
      await waitFor(() => calls().length === 3);
      door.closeAll('done');
      return calls();
    };
    // A place goes with the words to any computer, as it's known here.
    const place = ['on @ThisMac', { channel: 'ws:a', places: [{ tag: 'ThisMac', id: 'here', name: '0123456789abcdef', kind: 'computer', online: true }] }];
    expect(await sent('factory')).toEqual([['chats', ASK, null, { bring: [{ name: 'transkribe', origin: 'https://github.com/acme/transkribe.git', offer }] }], ['then this', { channel: 'ws:a' }], place]);
    // Only now, and only that factory, is asked whether it needs it.
    expect(followed).toEqual(['0123456789abcdef', offer.id]);
    expect(await sent()).toEqual([['chats', ASK], ['then this', { channel: 'ws:a' }], place]);
    expect(followed).toHaveLength(2);
  });
});
