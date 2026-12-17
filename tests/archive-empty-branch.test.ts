import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * B2-58: archiving a worktree that did nothing removes its branch, and Restore makes it again where
 * it started. One with any work keeps its branch. The same rule for git and for a Plastic task.
 */

// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

const { WorkspaceManager } = await import('../src/workspaces/manager.js');
const { WorkspaceStore } = await import('../src/workspaces/store.js');
const { Board } = await import('../src/core/board/board.js');
const { BoardWork } = await import('../src/core/board/work.js');
const { Store, initialState } = await import('../src/core/store.js');
type WorktreeEvent = import('../src/core/workspace-controller.js').WorktreeEvent;
type BoardWorkDeps = import('../src/core/board/work.js').BoardWorkDeps;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (name: string): string => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), name)));
  dirs.push(dir);
  return dir;
};

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

describe('a git worktree', () => {
  async function project() {
    const base = temp('beluga-empty-git-');
    const origin = path.join(base, 'app.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
    const repo = path.join(base, 'code', 'app');
    mkdirSync(repo, { recursive: true });
    sh(repo, 'init', '-b', 'main');
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 'T');
    writeFileSync(path.join(repo, 'README.md'), '# hi\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-m', 'init');
    sh(repo, 'remote', 'add', 'origin', origin);
    sh(repo, 'push', '-u', 'origin', 'main');
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [repo], hidden: [] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    const id = mgr.list.find((p) => p.root)!.id;
    const has = (branch: string): boolean => sh(repo, 'branch', '--list', branch) !== '';
    return { repo, origin, mgr, id, has };
  }

  it('made at the same time with one name, each gets a folder and branch of its own (B2-100)', async () => {
    const { mgr, id, has } = await project();
    const made = await Promise.all([1, 2, 3].map(() => mgr.createWorktree(id, 'same', 'main')));
    expect(new Set(made.map((w) => w.branch)).size).toBe(3);
    expect(new Set(made.map((w) => w.path)).size).toBe(3);
    for (const w of made) expect(has(w.branch!)).toBe(true);
  });

  it('that did nothing loses its branch on archive, and Restore makes it again at the commit it started from', async () => {
    const { repo, mgr, id, has } = await project();
    const ws = await mgr.createWorktree(id, 'idle');
    const start = sh(repo, 'rev-parse', ws.branch!);
    const said: string[] = [];
    await mgr.archive(ws.id, undefined, { say: (l) => said.push(l) });
    expect(has(ws.branch!)).toBe(false);
    expect(mgr.find(ws.id)).toMatchObject({ archived: true, branch: ws.branch, branchRemoved: { at: start } });
    expect(said).toHaveLength(1);

    // The base moved on meanwhile: it comes back where it started, not on the newest.
    writeFileSync(path.join(repo, 'later.txt'), 'x');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-m', 'later');
    sh(repo, 'push', 'origin', 'main');
    await mgr.restore(ws.id);
    const back = mgr.find(ws.id)!;
    expect(back).toMatchObject({ archived: false, branch: ws.branch });
    expect(back.branchRemoved).toBeUndefined();
    expect(sh(repo, 'rev-parse', ws.branch!)).toBe(start);
    expect(sh(ws.path, 'symbolic-ref', '--short', 'HEAD')).toBe(ws.branch);
    expect(existsSync(path.join(ws.path, 'README.md'))).toBe(true);
  });

  it('comes back as -2 when its branch name was taken meanwhile, and its board task keeps its status and its link', async () => {
    const { repo, mgr, id } = await project();
    const ws = await mgr.createWorktree(id, 'idle');
    const store = new Store(initialState('room'));
    const board = new Board({ store, dir: null, projectName: () => 'app' });
    let tell: (e: WorktreeEvent) => void = () => undefined;
    const controller = { onWorktree: (fn: typeof tell) => ((tell = fn), () => undefined) } as unknown as NonNullable<BoardWorkDeps['controller']>;
    const work = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
    const issue = board.create({ projectId: id, title: 'Idle', status: 'in_progress' }, work.me());
    board.linkWorktree(issue.key, ws.id, { branch: ws.branch, name: ws.name }, work.me());

    await mgr.archive(ws.id);
    tell({ kind: 'archived', id: ws.id });
    expect(board.need(issue.key)).toMatchObject({ status: 'in_progress', worktrees: [ws.id] });
    sh(repo, 'branch', ws.branch!, 'main');
    await mgr.restore(ws.id);
    store.dispatch({ type: 'projects', projects: mgr.list });
    tell({ kind: 'restored', id: ws.id });
    expect(mgr.find(ws.id)?.branch).toBe(`${ws.branch}-2`);
    expect(sh(ws.path, 'symbolic-ref', '--short', 'HEAD')).toBe(`${ws.branch}-2`);
    expect(board.need(issue.key)).toMatchObject({ status: 'in_progress', worktrees: [ws.id], branch: `${ws.branch}-2` });
  });

  it('with a commit or an uncommitted file keeps its branch', async () => {
    const { mgr, id, has } = await project();
    const committed = await mgr.createWorktree(id, 'committed');
    writeFileSync(path.join(committed.path, 'a.txt'), 'a');
    sh(committed.path, 'add', '.');
    sh(committed.path, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-m', 'work');
    const dirty = await mgr.createWorktree(id, 'dirty');
    writeFileSync(path.join(dirty.path, 'new.txt'), 'mine');
    for (const ws of [committed, dirty]) {
      await mgr.archive(ws.id);
      expect(has(ws.branch!)).toBe(true);
      expect(mgr.find(ws.id)?.branchRemoved).toBeUndefined();
    }
    await mgr.restore(dirty.id);
    expect(existsSync(path.join(dirty.path, 'new.txt'))).toBe(true);
  });

  it('that did nothing loses its branch with core.autocrlf on too (its files are CRLF on disk, LF in git)', async () => {
    const { repo, mgr, id, has } = await project();
    sh(repo, 'config', 'core.autocrlf', 'true');
    const ws = await mgr.createWorktree(id, 'crlf');
    // As a Windows checkout writes it: git still sees no change.
    writeFileSync(path.join(ws.path, 'README.md'), '# hi\r\n');
    sh(ws.path, 'add', 'README.md');
    expect(sh(ws.path, 'status', '--porcelain')).toBe('');
    await mgr.archive(ws.id);
    expect(has(ws.branch!)).toBe(false);
    expect(mgr.find(ws.id)?.branchRemoved).toBeDefined();
  });

  it('with a pull request, or with a task started from its branch, keeps its branch', async () => {
    const { mgr, id, has } = await project();
    const parent = await mgr.createWorktree(id, 'parent');
    await mgr.createWorktree(id, 'child', parent.branch!);
    await mgr.archive(parent.id);
    expect(has(parent.branch!)).toBe(true);
    expect(mgr.find(parent.id)?.branchRemoved).toBeUndefined();
    // The child has nothing on it either, and a pull request.
    const child = mgr.list.flatMap((p) => p.workspaces).find((w) => w.name === 'child')!;
    await mgr.archive(child.id, undefined, { pr: true });
    expect(has(child.branch!)).toBe(true);
    expect(mgr.find(child.id)?.branchRemoved).toBeUndefined();
  });

  it('pushed and empty: its remote branch goes only when there is no pull request; a remote that can’t be reached keeps the branch and says so', async () => {
    const { repo, origin, mgr, id, has } = await project();
    const onOrigin = (branch: string): boolean => execFileSync('git', ['branch', '--list', branch], { cwd: origin, stdio: 'pipe' }).toString().trim() !== '';
    const pushed = async (name: string) => {
      const ws = await mgr.createWorktree(id, name);
      sh(ws.path, 'push', '-u', 'origin', ws.branch!);
      return ws;
    };
    // Not known whether it has a pull request: it stays, here and there.
    const unknown = await pushed('unknown');
    await mgr.archive(unknown.id);
    expect([has(unknown.branch!), onOrigin(unknown.branch!)]).toEqual([true, true]);

    const none = await pushed('none');
    await mgr.archive(none.id, undefined, { pr: false });
    expect([has(none.branch!), onOrigin(none.branch!)]).toEqual([false, false]);

    const away = await pushed('away');
    sh(repo, 'remote', 'set-url', 'origin', path.join(origin, 'missing'));
    const said: string[] = [];
    await mgr.archive(away.id, undefined, { pr: false, say: (l) => said.push(l) });
    expect(mgr.find(away.id)).toMatchObject({ archived: true });
    expect(mgr.find(away.id)?.branchRemoved).toBeUndefined();
    expect(has(away.branch!)).toBe(true);
    expect(said).toHaveLength(1);
  });
});
