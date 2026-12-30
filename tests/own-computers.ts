import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { encodeProjectDir } from '../src/agent/runtime/claude/claude-sessions.js';
import { runAsAsker } from '../src/core/client-context.js';
import type { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { type LogItem, Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { dispatchCall } from '../src/daemon/dispatch.js';
import { AccessBook, memberRefuses } from '../src/factory/access.js';
import { mayHaveRun } from '../src/ipc/repeat-safe.js';
import { continueHere, continueThere } from '../src/machines/continue-there.js';
import type { MoveCaller } from '../src/machines/move-plan.js';
import type { AskedBy } from '../src/shared/asked-by.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Workspace } from '../src/workspaces/types.js';

/**
 * Continue On between two real Belugas' workspaces, through the calls a screen makes, each with a home
 * of its own (BLG-1902): to another computer of yours, with no team-up, and to a factory as a member.
 */

const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
const kept = Object.fromEntries(['BELUGA_HOME', 'HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR'].map((k) => [k, process.env[k]]));
const dirs: string[] = [];
const stops: Array<() => void> = [];
/** Called once by each test file that uses this. */
export const cleanUp = (): void => void afterEach(() => {
  stops.splice(0).forEach((s) => s());
  for (const [k, v] of Object.entries(kept)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
});

export const DEVICE: AskedBy = { kind: 'device', id: '0123456789abcdef', name: 'MacBook' };
export const MEMBER: AskedBy = { kind: 'member', id: 'ada-peer-id-0123456789', name: 'Ada' };

/** A Beluga with nothing in it. `asked`: who its calls come from, over a link (none: its own screen). */
export async function beluga(name: string, asked?: AskedBy) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), `own-${name}-`)));
  dirs.push(base);
  const env = { BELUGA_HOME: path.join(base, 'beluga'), HOME: base, USERPROFILE: base, CLAUDE_CONFIG_DIR: path.join(base, '.claude') };
  mkdirSync(env.BELUGA_HOME);
  Object.assign(process.env, env);
  const files = new WorkspaceStore(env.BELUGA_HOME);
  files.saveConfig({ roots: [], projects: [], hidden: [] });
  const store = new Store({ ...initialState('room'), selfId: name });
  const c = new WorkspaceController({ manager: new WorkspaceManager(files), store, shares: new ShareService([]), selfId: () => name, toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: env.CLAUDE_CONFIG_DIR });
  await c.refresh();
  stops.push(() => c.stop());
  const host = { stepsToMove: () => ({ steps: {}, left: 0 }), keepMoved: () => undefined, secretsOf: () => [] };
  const session = { store, workspaces: c, host } as unknown as Session;
  const book = new AccessBook(path.join(base, 'access.json'));
  /** Calls whose answer is lost once, after they ran there. */
  const lose = new Set<string>();
  const calls: string[] = [];
  let offline = false;
  const caller: MoveCaller = {
    call: async (method, ...args) => {
      if (offline) throw new Error(`${name} can’t be reached right now; Beluga keeps trying`);
      calls.push(method);
      const sent = JSON.parse(JSON.stringify(args)) as unknown[];
      if (asked?.kind === 'member') {
        const why = memberRefuses(store.getState(), book, { method, args: sent, peer: asked.id, admin: false });
        if (why) throw new Error(why);
      }
      Object.assign(process.env, env);
      const out = await runAsAsker(asked, () => dispatchCall(session, name, method, sent));
      if (!out.ok) throw new Error(out.error);
      if (lose.delete(method)) throw new Error(mayHaveRun(name));
      return out.value === undefined ? undefined : JSON.parse(JSON.stringify(out.value));
    },
  };
  const all = (): Workspace[] => store.getState().projects.flatMap((p) => p.workspaces);
  return { base, env, store, session, c, caller, lose, calls, all, live: () => all().filter((w) => w.kind === 'worktree' && !w.archived), off: (v: boolean) => void (offline = v) };
}
type Beluga = Awaited<ReturnType<typeof beluga>>;

/** An address that no computer can clone, as a private repository is to one with no sign-in. */
const PRIVATE = 'https://127.0.0.1:1/team/shop.git';

/** A project with no remote on `at` (`remote`: a private one, that `at` may push to), and a worktree of it with every kind of work in it. */
export async function work(at: Beluga, remote?: 'private') {
  Object.assign(process.env, at.env);
  const root = path.join(at.base, 'code', 'shop');
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(root, 'README.md'), '# shop\n');
  writeFileSync(path.join(root, '.gitignore'), '.beluga/\nbuild/\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'start');
  const pushed = path.join(at.base, 'origin.git');
  if (remote) {
    git(at.base, 'init', '-q', '--bare', pushed);
    git(root, 'remote', 'add', 'origin', PRIVATE);
    git(root, 'remote', 'set-url', '--push', 'origin', pushed);
    git(root, 'push', '-q', 'origin', 'main');
  }
  const project = (await at.c.addProject(root)).project!;
  const ws = await at.c.manager.createWorktree(project.id, 'fix cart');
  await at.c.refresh();
  writeFileSync(path.join(ws.path, 'cart.ts'), 'export const cart = 1;\n');
  git(ws.path, 'add', '.');
  git(ws.path, 'commit', '-q', '-m', 'cart');
  writeFileSync(path.join(ws.path, 'cart.ts'), 'export const cart = 2;\n');
  writeFileSync(path.join(ws.path, 'new.ts'), 'new\n');
  mkdirSync(path.join(ws.path, '.beluga', 'scratch'), { recursive: true });
  writeFileSync(path.join(ws.path, '.beluga', 'scratch', 'notes.md'), 'notes');
  at.c.manager.saveHistory(ws.id, [{ id: 'h1', type: 'chat', channel: `ws:${ws.id}`, from: 'mac', name: 'Kay', text: 'fix the cart', ts: 1, byAgent: false } as LogItem]);
  const session = path.join(at.env.CLAUDE_CONFIG_DIR, 'projects', encodeProjectDir(ws.path), 'sess-1.jsonl');
  mkdirSync(path.dirname(session), { recursive: true });
  writeFileSync(session, '{"type":"user"}\n');
  at.c.manager.rememberSession(ws.id, 'sess-1', 'claude', ws.path);
  await at.c.refresh();
  return { root, pushed, id: ws.id, tip: git(ws.path, 'rev-parse', 'HEAD') };
}

/** Everything that was in the worktree is in the one worktree that is live on `at`. */
function whole(at: Beluga, tip: string): Workspace {
  Object.assign(process.env, at.env);
  const live = at.live();
  expect(live).toHaveLength(1);
  const [ws] = live;
  expect(git(ws!.path, 'rev-parse', 'HEAD')).toBe(tip);
  expect(readFileSync(path.join(ws!.path, 'cart.ts'), 'utf8')).toBe('export const cart = 2;\n');
  expect(git(ws!.path, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort()).toEqual(['?? new.ts', 'M cart.ts']);
  expect(readFileSync(path.join(ws!.path, '.beluga', 'scratch', 'notes.md'), 'utf8')).toBe('notes');
  expect(at.c.manager.loadHistory<LogItem & { text?: string }>(ws!.id).map((l) => l.text)).toContain('fix the cart');
  expect(at.c.manager.find(ws!.id)?.sessionId).toBe('sess-1');
  expect(existsSync(path.join(at.env.CLAUDE_CONFIG_DIR, 'projects', encodeProjectDir(ws!.path), 'sess-1.jsonl'))).toBe(true);
  return ws!;
}

/** A real pause, however short: a clone there goes on while its run is asked about. */
const quick = { sleep: () => new Promise<void>((r) => setTimeout(r, 5)), pollMs: 1 };
const out = (mac: Beluga, there: Beluga, id: string) => continueThere({ local: mac.caller, remote: there.caller, workspaceId: id, fromName: 'MacBook', toName: 'the other', ...quick });
const back = (mac: Beluga, there: Beluga, id: string) => continueHere({ local: mac.caller, remote: there.caller, workspaceId: id, thereName: 'the other', hereName: 'MacBook', ...quick });

/** What holds for a worktree that moves to a place whose calls come from `asked`, and back. */
export function moves(asked: AskedBy): void {
  it('and comes back has all of its work, and its project with no remote goes once', async () => {
    const mac = await beluga('mac');
    const there = await beluga('there', asked);
    const { root, id, tip } = await work(mac);
    const made = await out(mac, there, id);
    expect(whole(there, tip).id).toBe(made);
    expect(mac.live()).toEqual([]);
    expect(there.store.getState().projects.filter((p) => p.root).map((p) => p.name)).toEqual(['shop']);

    const again = await back(mac, there, made);
    expect(whole(mac, tip).id).toBe(again);
    expect(there.live()).toEqual([]);
    // To the project it came from, not a copy.
    expect(mac.store.getState().projects.filter((p) => p.root).map((p) => realpathSync(p.root))).toEqual([root]);

    await out(mac, there, again);
    whole(there, tip);
    expect(there.calls.filter((c) => c === 'workspaces.moveProjectLand')).toHaveLength(1);
  });

  it('of a repository that can’t be cloned there goes over the link with nothing pushed, and comes back to its project', async () => {
    const mac = await beluga('mac');
    const there = await beluga('there', asked);
    const { root, pushed, id, tip } = await work(mac, 'private');
    // Another project there with its name is never taken for it.
    Object.assign(process.env, there.env);
    const other = path.join(there.base, 'other', 'shop');
    mkdirSync(other, { recursive: true });
    git(other, 'init', '-q', '-b', 'main');
    git(other, 'commit', '-q', '--allow-empty', '-m', 'another shop');
    await there.c.addProject(other);
    const onOrigin = (): string => git(pushed, 'for-each-ref', '--format=%(refname) %(objectname)');
    const before = onOrigin();

    const made = await out(mac, there, id);
    expect(whole(there, tip).id).toBe(made);
    expect(mac.live()).toEqual([]);
    const copy = there.store.getState().projects.find((p) => p.workspaces.some((w) => w.id === made))!;
    expect(realpathSync(copy.root)).not.toBe(other);
    expect(onOrigin()).toBe(before);

    // More is done there, on top of what went.
    const at = there.all().find((w) => w.id === made)!.path;
    git(at, 'commit', '-q', '--allow-empty', '-m', 'done there');
    const next = git(at, 'rev-parse', 'HEAD');
    const again = await back(mac, there, made);
    expect(whole(mac, next).id).toBe(again);
    expect(mac.store.getState().projects.filter((p) => p.root).map((p) => realpathSync(p.root))).toEqual([root]);

    // main moved on origin meanwhile, and the branch is on it: the copy there has no origin to get that from.
    const tree = mac.all().find((w) => w.id === again)!.path;
    git(tree, 'commit', '-q', '--allow-empty', '-m', 'more');
    git(root, 'update-ref', 'refs/remotes/origin/main', git(tree, 'rev-parse', 'HEAD'));
    git(tree, 'commit', '-q', '--allow-empty', '-m', 'and more');
    const last = git(tree, 'rev-parse', 'HEAD');
    await out(mac, there, again);
    whole(there, last);
    expect(there.calls.filter((c) => c === 'workspaces.moveProjectLand')).toHaveLength(1);
    expect(there.calls.filter((c) => c === 'machines.ready.start')).toHaveLength(1);
    expect(onOrigin()).toBe(before);
  });

  it('whose answers are lost on the way goes over once, and is live in one place', async () => {
    const mac = await beluga('mac');
    const there = await beluga('there', asked);
    const { id, tip } = await work(mac);
    for (const m of ['workspaces.moveReceive', 'workspaces.moveProjectLand', 'workspaces.moveLand']) there.lose.add(m);
    const made = await out(mac, there, id);
    expect(whole(there, tip).id).toBe(made);
    expect(mac.live()).toEqual([]);
    for (const m of ['workspaces.moveChunk', 'workspaces.moveDone']) there.lose.add(m);
    await back(mac, there, made);
    whole(mac, tip);
    expect(there.live()).toEqual([]);
  });

  it('that is offline, before or halfway, stays as it was', async () => {
    const mac = await beluga('mac');
    const there = await beluga('there', asked);
    const { id, tip } = await work(mac);
    there.off(true);
    await expect(out(mac, there, id)).rejects.toThrow();
    expect(whole(mac, tip).id).toBe(id);
    there.off(false);
    // Gone once its pieces are on their way.
    const cut: MoveCaller = { call: async (m, ...a) => (m === 'workspaces.moveLand' && there.off(true), there.caller.call(m, ...a)) };
    await expect(out(mac, { ...there, caller: cut }, id)).rejects.toThrow(/can’t be reached/);
    expect(whole(mac, tip).id).toBe(id);
    there.off(false);
    expect(there.live()).toEqual([]);
    expect(readdirSync(path.join(there.store.getState().projects.find((p) => p.name === 'shop')!.root, '..'))).toEqual(['shop']);
  });

  it('and never says if it archived the old one keeps the new one: the work is never in no list', async () => {
    const mac = await beluga('mac');
    const there = await beluga('there', asked);
    const { id, tip } = await work(mac);
    const made = await out(mac, there, id);
    const cut: MoveCaller = {
      call: async (m, ...a) => {
        const got = await there.caller.call(m, ...a);
        if (m !== 'workspaces.moveDone') return got;
        there.off(true);
        throw new Error(mayHaveRun('there'));
      },
    };
    await back(mac, { ...there, caller: cut }, made);
    whole(mac, tip);
  });
}
