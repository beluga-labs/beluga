import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { CONTINUE_PROMPT } from '../src/core/workspace-controller.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { TerminalManager } from '../src/terminal/index.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { attach, waitFor } from './helpers.js';

/**
 * A chat in a project's main folder: your own agent may change things there, and Continue in a
 * New Worktree moves that same chat into a new worktree, where Claude goes on.
 */

const keys = deriveKeys(generateSecret());
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];
const home = process.env.BELUGA_HOME;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-move-')));
  process.env.BELUGA_HOME = path.join(base, 'klaud-home');
  terminals = new TerminalManager();
  hub = await startHub({ keys });
});

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  process.env.BELUGA_HOME = home;
  delete process.env.CLAUDE_CONFIG_DIR;
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

function repo(): string {
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  const dir = path.join(base, 'code', 'app');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), '# app\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-u', 'origin', 'main');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}

async function solo(dir: string, script: (input: AgentRunInput) => Promise<string>) {
  const store = new Store(initialState('test', 'ask'));
  const client = new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'kay', shares: [], agent: true }, reconnect: false });
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [dir], hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const runs: AgentRunInput[] = [];
  const session = new Session({
    client,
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
    createAgent: (): AgentBackend => ({
      nameTask: async () => 'blue-button',
      run: async (input) => {
        runs.push(input);
        return script(input);
      },
    }),
  });
  const screen = attach(session);
  session.start();
  sessions.push(session);
  await waitFor(() => store.getState().self, 4000);
  return { session, state: store.getState, screen: screen.store, runs, workspaces };
}

const projectOf = (w: WorkspaceManager) => w.list.find((p) => p.root)!;
const said = (state: () => ReturnType<Store['getState']>, channel: string): string[] => state().log.filter((l) => l.channel === channel).map((l) => ('text' in l ? l.text : ''));

describe('a chat in the main folder', () => {
  it('is your own: its Claude may change things there, and the chat stays where it is', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async () => 'Changed.');
    const project = projectOf(kay.workspaces);
    await kay.session.workspaces!.startChat(project.id, 'Please make the button blue');
    await waitFor(() => kay.runs.length === 1, 4000);
    expect(kay.runs[0]!.place).toMatchObject({ cwd: dir });
    expect(kay.runs[0]!.place?.askOnly).toBeUndefined();
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    await waitFor(() => said(kay.state, `ws:${chat.id}`).includes('Changed.'), 4000);
    expect(kay.state().approvals).toEqual([]);
    expect(kay.state().questions).toEqual([]);
  });

  it('continues in a worktree from the button, with what you asked last when no task is given', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async () => 'Answered.');
    const project = projectOf(kay.workspaces);
    await kay.session.workspaces!.startChat(project.id, 'Where is the login code?');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    const moving = kay.session.workspaces!.continueInWorktree(chat.id, async (p) => `named-${p.split(' ')[0]!.toLowerCase()}`, {});
    // The sheet doesn't wait: Continue again while it's moving joins that move, it doesn't start another.
    const again = kay.session.workspaces!.continueInWorktree(chat.id, async () => 'other', {});
    const id = await moving;
    expect(await again).toBe(id);
    expect(id?.name).toBe('named-where');
    await waitFor(() => kay.runs.length === 2, 4000);
    expect(kay.runs[1]!.prompt.startsWith(`${CONTINUE_PROMPT}\n\n<note>`)).toBe(true);
    expect(kay.runs[1]!.place?.cwd).toBe(id!.path);
  });

  it('shows the task once when it is word-for-word what you asked last', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async () => 'Answered.');
    const project = projectOf(kay.workspaces);
    await kay.session.workspaces!.startChat(project.id, 'Make the  login button blue');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    await waitFor(() => said(kay.state, `ws:${chat.id}`).includes('Answered.'), 4000);
    // The sheet starts with what you asked last (trimmed): the task is the same message.
    const ws = await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'blue-login', { task: 'Make the login button blue' });
    await waitFor(() => kay.runs.length === 2, 4000);
    // Claude still starts on it, there…
    // …with the worktree's own rules after it: the conversation began under the main folder's (questions only, never commit).
    expect(kay.runs[1]!.prompt).toMatch(/^Make the login button blue\n\n<note>\n[\s\S]*not in the main folder[\s\S]*commit[\s\S]*<\/note>$/);
    expect(kay.runs[1]!.place?.cwd).toBe(ws!.path);
    await waitFor(() => said(kay.state, `ws:${ws!.id}`).filter((t) => t === 'Answered.').length === 2, 4000);
    // …but the conversation shows your message once (the one carried over).
    const mine = kay.state().log.filter((l) => l.channel === `ws:${ws!.id}` && l.type === 'chat' && l.from === kay.state().self?.peerId);
    expect(mine.map((l) => ('text' in l ? l.text : ''))).toEqual(['Make the  login button blue']);
  });

  it('still shows a different task as your message', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async () => 'Answered.');
    const project = projectOf(kay.workspaces);
    await kay.session.workspaces!.startChat(project.id, 'How does login work?');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    await waitFor(() => said(kay.state, `ws:${chat.id}`).includes('Answered.'), 4000);
    const ws = await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'login-fix', { task: 'Fix the login bug' });
    await waitFor(() => kay.runs.length === 2, 4000);
    const mine = () => kay.state().log.filter((l) => l.channel === `ws:${ws!.id}` && l.type === 'chat' && l.from === kay.state().self?.peerId).map((l) => ('text' in l ? l.text : ''));
    await waitFor(() => mine().includes('Fix the login bug'), 4000);
    expect(mine()).toEqual(['How does login work?', 'Fix the login bug']);
  });
});
