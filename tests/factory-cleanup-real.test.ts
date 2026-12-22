import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { sweepResidue } from '../src/factory/residue-run.js';
import { cleanWorktrees } from '../src/factory/upkeep-run.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { deletesSettled } from '../src/workspaces/others.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Workspace } from '../src/workspaces/types.js';

/** A factory's daily cleanup on real worktrees (BLG-1708): what it archives, and what it never takes. */

const DAY = 86_400_000;
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV });

let base: string;
let repo: string;
let store: Store;
let manager: WorkspaceManager;
let ctl: WorkspaceController;
let running: string[];

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-cleanup-')));
  repo = path.join(base, 'app');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [repo], hidden: [] });
  store = new Store(initialState('room'));
  manager = new WorkspaceManager(wsStore);
  manager.mergedPrAtHead = async () => false;
  ctl = new WorkspaceController({ manager, store, shares: new ShareService([]), selfId: () => 'me', toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(base, 'claude') });
  running = [];
  await ctl.refresh();
});
afterEach(async () => {
  await deletesSettled();
  rmSync(base, { recursive: true, force: true });
});

const projectId = (): string => store.getState().projects.find((p) => p.root)!.id;
const make = async (name: string): Promise<Workspace> => (await ctl.newWorktree(projectId(), name, { quiet: true }))!;
const commit = (w: Workspace, file: string): void => {
  writeFileSync(path.join(w.path, file), file);
  git(w.path, 'add', '-A');
  git(w.path, 'commit', '-q', '-m', file);
};
const origin = (): void => {
  git(base, 'init', '-q', '--bare', 'origin.git');
  git(repo, 'remote', 'add', 'origin', path.join(base, 'origin.git'));
  git(repo, 'push', '-q', '-u', 'origin', 'main');
};
const clean = async (days: number) => {
  const runs = { ownerOf: () => 'mia', queue: { runs: () => ({ running: running.map((key) => ({ key })) }), line: () => [] } } as unknown as Parameters<typeof cleanWorktrees>[0];
  return (await cleanWorktrees(runs, { store, workspaces: ctl, notify: () => undefined }, 14, Date.now() + days * DAY))!;
};

describe('the daily cleanup', () => {
  it('archives an old worktree with nothing in it; the sweep then leaves it in the archive, and it comes back', async () => {
    const w = await make('nothing');
    expect((await clean(13)).archived).toEqual([]);
    expect((await clean(15)).archived).toEqual([w.id]);
    expect(existsSync(w.path)).toBe(false);
    expect((await sweepResidue({ session: { store, workspaces: ctl }, dir: base })).removed).toEqual([]);
    expect(manager.find(w.id)).toMatchObject({ archived: true });
    expect(manager.find(w.id)?.kept).toBeUndefined();
    await ctl.restore(w.id);
    expect(existsSync(w.path)).toBe(true);
  }, 60_000);

  it('keeps work that is only there, and says why', async () => {
    const dirty = await make('dirty');
    writeFileSync(path.join(dirty.path, 'new.txt'), 'x');
    const ahead = await make('ahead');
    commit(ahead, 'a.txt');
    const out = await clean(15);
    expect(out.archived).toEqual([]);
    expect(Object.fromEntries(out.kept.map((k) => [k.name, k.why]))).toEqual({ dirty: 'it has changes not committed', ahead: 'it has commits not pushed' });
  }, 60_000);

  it('archives squash-merged work whose remote branch is gone, and merged work in a project with no remote', async () => {
    const local = await make('local-merge');
    commit(local, 'l.txt');
    git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', local.branch!);
    expect((await clean(15)).archived).toEqual([local.id]);
    origin();
    await ctl.refresh();
    const squashed = await make('squashed');
    commit(squashed, 'one.txt');
    commit(squashed, 'two.txt');
    git(squashed.path, 'push', '-q', '-u', 'origin', squashed.branch!);
    git(repo, 'merge', '-q', '--squash', squashed.branch!);
    git(repo, 'commit', '-q', '-m', 'squashed (#1)');
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'push', '-q', 'origin', '--delete', squashed.branch!);
    expect((await clean(15)).archived).toEqual([squashed.id]);
  }, 60_000);

  it('never takes one with an open pull request, one kept, or one another tool made', async () => {
    const pr = await make('has-pr');
    store.dispatch({ type: 'pr', id: pr.id, pr: { number: 1, state: 'OPEN', title: 't', url: 'https://x' } } as never);
    const kept = await make('kept');
    manager.markKept(kept.id, 'you kept it');
    git(repo, 'worktree', 'add', '-q', '-b', 'by-hand', path.join(base, 'by-hand'));
    await ctl.refresh();
    const out = await clean(15);
    expect(out.archived).toEqual([]);
    expect(out.kept).toEqual([]);
    expect(existsSync(path.join(base, 'by-hand'))).toBe(true);
  }, 60_000);

  it('never takes the worktree of a chat at work, though nothing runs under the worktree’s own name', async () => {
    const chat = (await ctl.newChat('chats', 'job'))!;
    const { wt } = await manager.attachWorktree(chat.id, 'its-work', { project: projectId() });
    await ctl.refresh();
    const w = store.getState().projects.flatMap((p) => p.workspaces).find((x) => x.chat === chat.id)!;
    expect(w.id).toBe(wt.id);
    running = [`ws:${chat.id}`];
    expect((await clean(15)).archived).toEqual([]);
    running = [];
    // Quiet now, but the chat was used lately.
    manager.addUsage(chat.id, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 }, Date.now() + 10 * DAY);
    await ctl.refresh();
    expect((await clean(15)).archived).toEqual([]);
    expect((await clean(25)).archived).toEqual([w.id]);
  }, 60_000);
});
