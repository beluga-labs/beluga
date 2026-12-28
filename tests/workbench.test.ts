
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import type { PullRequest } from '../src/core/work-store.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { TerminalManager } from '../src/terminal/index.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { runId, setupId } from '../src/core/workbench.js';
import { attach, waitFor } from './helpers.js';
import { canClone } from '../src/workspaces/clone-tree.js';

/** Windows' runners make worktrees and start Git Bash several times slower. */
const SLOW = process.platform === 'win32' ? 3 : 1;

const keys = deriveKeys(generateSecret());
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];
const home = process.env.BELUGA_HOME;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-bench-')));
  process.env.BELUGA_HOME = path.join(base, 'klaud-home');
  terminals = new TerminalManager();
});

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  process.env.BELUGA_HOME = home;
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

function repo(files: Record<string, string> = {}): string {
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  const dir = path.join(base, 'code', 'app');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(dir, 'README.md'), '# app\n');
  for (const [f, c] of Object.entries(files)) writeFileSync(path.join(dir, f), c);
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-u', 'origin', 'main');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}

async function solo(dir: string, opts: { findPr?: (d: string, b: string) => Promise<PullRequest | undefined>; script?: (i: AgentRunInput) => Promise<string>; fixSetup?: AgentBackend['fixSetup']; agent?: Partial<AgentBackend> } = {}) {
  const store = new Store(initialState('test', 'ask'));
  const client = new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'kay', shares: [], agent: true }, reconnect: false });
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [dir], hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const runs: AgentRunInput[] = [];
  const desktop: string[] = [];
  const opened: string[] = [];
  const session = new Session({
    client,
    store,
    shares: new ShareService([]),
    agentCwd: base,
    workspaces,
    terminals,
    hasGh: async () => true,
    findPr: opts.findPr ?? (async () => undefined),
    open: (t) => void opened.push(t),
    desktopNotify: (n) => void desktop.push(n.title),
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    saveSettings: () => undefined,
    createAgent: (): AgentBackend => ({
      run: async (input) => {
        runs.push(input);
        input.onEvent('usage', JSON.stringify({ input: 1000, output: 200, cacheRead: 5000, cacheWrite: 300, cost: 0.05, session: 's1' }));
        return opts.script ? opts.script(input) : 'done';
      },
      ...(opts.fixSetup ? { fixSetup: opts.fixSetup } : {}),
      ...opts.agent,
    }),
  });
  const screen = attach(session);
  session.start();
  sessions.push(session);
  await waitFor(() => store.getState().self, 4000);
  return { session, store, state: store.getState, screen: screen.store, runs, workspaces, desktop, opened, bench: session.workbench! };
}

const projectOf = (w: WorkspaceManager) => w.list.find((p) => p.root)!;

describe('setup and run scripts', () => {
  it('runs the setup command in every new worktree, in its terminal, and reports the result', async () => {
    hub = await startHub({ keys });
    const dir = repo({ 'klaud.json': JSON.stringify({ scripts: { setup: 'echo installing && touch .ready', run: 'echo serving; sleep 30' } }) });
    const kay = await solo(dir);
    expect(projectOf(kay.workspaces).scripts?.setup).toEqual({ command: 'echo installing && touch .ready', source: 'klaud.json' });
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'feature');
    // It comes from the repository, so the first time it asks; "always" remembers this command.
    await waitFor(() => kay.state().approvals.length === 1, 4000);
    expect(kay.state().approvals[0]?.title).toBe("app's klaud.json wants to run its setup in new worktrees");
    // Asked about that worktree: its notification opens its chat, not Your Mac.
    expect(kay.state().approvals[0]?.channel).toBe(`ws:${ws!.id}`);
    kay.session.answerApproval('always');
    // A new worktree and a login shell can take a while on a busy CI runner: generous waits. Flaky on
    // CI's Linux runner only (its shell stopped with no output): if it hangs again, say how it ended.
    await waitFor(() => kay.state().setup[ws!.id]?.status === 'done', SLOW * 20_000).catch((err: unknown) => {
      const term = terminals.get(setupId(ws!.id));
      throw new Error(`${String(err)}: ${JSON.stringify({ setup: kay.state().setup[ws!.id], exited: term?.exited, terminal: term?.backlog().slice(-300) })}`);
    });
    const next = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'second');
    await waitFor(() => kay.state().setup[next!.id]?.status === 'done', SLOW * 20_000);
    expect(kay.state().approvals).toHaveLength(0);
    const setup = terminals.get(setupId(ws!.id))!;
    expect(setup.backlog()).toContain('installing');

    const run = kay.bench.run(ws!.id)!;
    await waitFor(() => run.backlog().includes('serving'), 20_000);
    expect(kay.bench.run(ws!.id)).toBe(run); // already running: the same session
    kay.bench.stopRun(ws!.id);
    await waitFor(() => !terminals.get(runId(ws!.id))?.running, 8000);
  }, 90_000);

  it.skipIf(process.platform === 'win32')('reuses the main folder’s installed packages, and installs from scratch when setup fails with them (BLG-1065)', async () => {
    hub = await startHub({ keys });
    const lock = JSON.stringify({ name: 'app', lockfileVersion: 3, packages: { '': { name: 'app' }, 'node_modules/left-pad': { version: '1.3.0' } } });
    // The first setup in a worktree with the reused packages fails (as if they didn't fit); from scratch it works.
    const setup = 'if [ -f node_modules/left-pad/index.js ]; then echo "with the reused ones"; exit 4; fi; touch .ready';
    const dir = repo({ 'package-lock.json': lock, 'package.json': '{"name":"app"}', '.gitignore': 'node_modules/\n', 'klaud.json': JSON.stringify({ scripts: { setup } }) });
    // Only where the disk clones (a Mac always does; Linux on btrfs or XFS).
    const clones = (await canClone(dir, path.join(base, 'home', 'workspaces'))).ok;
    if (process.platform !== 'darwin' && !clones) return;
    expect(clones).toBe(true);
    mkdirSync(path.join(dir, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
    writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/left-pad': { version: '1.3.0' } } }));
    const kay = await solo(dir);
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'reuse');
    await waitFor(() => kay.state().approvals.length === 1, 4000);
    kay.session.answerApproval('yes');
    await waitFor(() => kay.state().setup[ws!.id]?.status === 'done', SLOW * 20_000).catch((err: unknown) => {
      throw new Error(`${String(err)}: ${JSON.stringify({ setup: kay.state().setup[ws!.id], terminal: terminals.get(setupId(ws!.id))?.backlog().slice(-400) })}`);
    });
    expect(existsSync(path.join(ws!.path, '.ready'))).toBe(true);
    // What was reused went before it ran again.
    expect(existsSync(path.join(ws!.path, 'node_modules'))).toBe(false);
    expect(terminals.get(setupId(ws!.id))!.backlog()).not.toContain('Reused node_modules');

    // When it fits, it stays, and the terminal says where it came from.
    rmSync(path.join(dir, 'klaud.json'));
    kay.bench.setScript(projectOf(kay.workspaces).id, 'setup', 'test -f node_modules/left-pad/index.js && touch .ready');
    const next = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'reuse-two');
    await waitFor(() => kay.state().setup[next!.id]?.status === 'done', SLOW * 20_000).catch((err: unknown) => {
      throw new Error(`${String(err)}: ${JSON.stringify({ setup: kay.state().setup[next!.id], terminal: terminals.get(setupId(next!.id))?.backlog().slice(-400) })}`);
    });
    expect(terminals.get(setupId(next!.id))!.backlog()).toContain('Reused node_modules from the main folder (same package-lock.json)');
    expect(existsSync(path.join(next!.path, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
  }, 90_000);
});

describe('pull requests', () => {
  it('asks Claude with your PR instructions, then follows the PR and its checks', async () => {
    hub = await startHub({ keys });
    const dir = repo();
    let pr: PullRequest | undefined;
    const kay = await solo(dir, { findPr: async () => pr });
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'auth');
    kay.bench.createPr(ws!.id, 'mention the migration');
    await waitFor(() => kay.runs.length === 1, 4000);
    expect(kay.runs[0]?.prompt).toContain('gh pr create --base main --head beluga/auth');
    expect(kay.runs[0]?.prompt).toContain('For this pull request, also: mention the migration');
    expect(kay.runs[0]?.prompt).toContain('## Why');

    kay.screen.dispatch({ type: 'view', view: { kind: 'overview' } });
    pr = { number: 7, url: 'https://github.com/x/app/pull/7', state: 'OPEN', title: 'Add auth', draft: false, checks: 'pending' };
    await kay.bench.refreshPrs(ws!.id);
    expect(kay.state().prs[ws!.id]?.number).toBe(7);
    await waitFor(() => kay.state().inbox.some((n) => n.title === 'Pull request #7 is open for auth'), 4000);
    pr = { ...pr, checks: 'failing' };
    await kay.bench.refreshPrs(ws!.id);
    await waitFor(() => kay.state().inbox.some((n) => n.title === 'Checks failing on PR #7'), 4000);
    kay.bench.fixChecks(ws!.id);
    await waitFor(() => kay.runs.length === 2, 4000);
    expect(kay.runs[1]?.prompt).toContain('gh run view --log-failed');
    kay.bench.openPr(ws!.id);
    expect(kay.opened).toEqual(['https://github.com/x/app/pull/7']);
  });
});

describe('models, usage, space and search', () => {
  it('deleting or archiving a worktree stops the Claude working in it, and nothing lands in its conversation after', async () => {
    hub = await startHub({ keys });
    // A Claude that works until it's stopped (a slow one: Windows' runners showed it, BLG-728).
    const stopped: string[] = [];
    const kay = await solo(repo(), {
      script: (i) =>
        new Promise((resolve) => {
          const t = setTimeout(() => resolve('finished anyway'), 20_000);
          i.signal.addEventListener('abort', () => (clearTimeout(t), stopped.push(i.prompt), resolve('stopped')));
        }),
    });
    const p = projectOf(kay.workspaces);
    for (const [name, leave] of [
      ['deleted', (id: string) => kay.session.workspaces!.remove(id)],
      ['archived', (id: string) => kay.session.workspaces!.archive(id)],
    ] as const) {
      const ws = await kay.session.workspaces!.newWorktree(p.id, name);
      kay.session.askOwnClaude(`work in ${name}`, `ws:${ws!.id}`);
      await waitFor(() => kay.runs.some((r) => r.prompt.includes(`work in ${name}`)), 4000);
      await leave(ws!.id);
      expect(stopped.some((x) => x.includes(`work in ${name}`))).toBe(true);
      expect(kay.session.host.runningIn(`ws:${ws!.id}`)).toBe(false);
      if (name === 'deleted') {
        await new Promise((r) => setTimeout(r, 100));
        expect(kay.state().log.filter((l) => l.channel === `ws:${ws!.id}`)).toEqual([]);
        // Its run's last words, echoed back by the hub after the clear (on a slow computer): they don't land either.
        const self = kay.session.selfId;
        kay.session.send({ kind: 'agent_event', requestId: 'late', requester: self, event: 'error', text: 'Stopped: its worktree was deleted', channel: `ws:${ws!.id}` }, { to: self });
        kay.session.send({ kind: 'agent_event', requestId: 'marker', requester: self, event: 'error', text: 'after', channel: 'room' }, { to: self });
        await waitFor(() => kay.state().log.some((l) => l.channel === 'room' && 'text' in l && l.text === 'after'), 4000);
        expect(kay.state().log.some((l) => l.channel === `ws:${ws!.id}`)).toBe(false);
      }
    }
  });
});
