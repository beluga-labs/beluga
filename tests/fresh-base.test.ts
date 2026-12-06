import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/** A task started after local main moved (merged here, not pushed) starts at the new main, in every copy mode. */
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();

// One repo for the whole file (a local bare origin, no network); every case adds its own worktree.
let base: string;
let root: string;
let mgr: WorkspaceManager;
let main: string;
const saved = { ...process.env };

beforeAll(async () => {
  // No background maintenance or gc from any git call, the manager's included.
  Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'gc.auto', GIT_CONFIG_VALUE_1: '0', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' });
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'fresh-base-')));
  root = path.join(base, 'code', 'app');
  git(base, 'init', '-q', '-b', 'main', root);
  writeFileSync(path.join(root, 'a.txt'), 'one\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'one');
  git(base, 'clone', '-q', '--bare', root, 'origin.git');
  git(root, 'remote', 'add', 'origin', path.join(base, 'origin.git'));
  git(root, 'fetch', '-q', 'origin');
  git(root, 'remote', 'set-head', 'origin', 'main');
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  mgr = new WorkspaceManager(store);
  await mgr.refresh();
});

afterAll(() => {
  process.env = saved;
  rmSync(base, { recursive: true, force: true });
});

const project = () => mgr.list.find((p) => p.root === root)!;

describe('a started task begins at the current local main', () => {
  // Runs first (a file's describes run in order), while local main and origin/main are the same commit.
  it('keeps origin/main when local main has nothing newer', async () => {
    expect(project().base).toBe('origin/main');
    const ws = await mgr.createWorktree(project().id, 'plain');
    expect(ws.base).toBe('origin/main');
    expect(git(ws.path, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'origin/main'));
  });
});

describe('a started task begins at local main once it moved past origin', () => {
  beforeAll(() => {
    // Merged here, not pushed.
    writeFileSync(path.join(root, 'b.txt'), 'two\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'two');
    main = git(root, 'rev-parse', 'main');
  });

  for (const copy of ['full', 'lean', 'instant', 'cached'] as const) {
    it(`a new worktree (${copy} copy)`, async () => {
      const ws = await mgr.createWorktree(project().id, `task-${copy}`, undefined, { copy });
      expect(git(ws.path, 'rev-parse', 'HEAD')).toBe(main);
      // Still measured against origin, so later updates see what lands there.
      expect(ws.base).toBe('origin/main');
    });
  }

  it('a turn task', async () => {
    const turn = await mgr.createTurnTask(project().id, 'turn-task');
    expect(git(root, 'rev-parse', turn.turn!.branch)).toBe(main);
    expect(turn.turn!.base).toBe('origin/main');
  });

  it('a base the user picked is kept as it is', async () => {
    const ws = await mgr.createWorktree(project().id, 'picked', 'origin/main');
    expect(git(ws.path, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'origin/main'));
  });
});

describe('a started task stays on origin/main once the two split apart', () => {
  beforeAll(() => {
    // Someone else's commit lands on origin, so local main and origin/main each have one the other lacks.
    git(root, 'checkout', '-q', '-b', 'other', 'origin/main');
    writeFileSync(path.join(root, 'c.txt'), 'three\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'three');
    git(root, 'push', '-q', 'origin', 'other:main');
    git(root, 'checkout', '-q', 'main');
  });

  it('a new worktree', async () => {
    const ws = await mgr.createWorktree(project().id, 'split');
    expect(git(ws.path, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'origin/main'));
    expect(git(ws.path, 'rev-parse', 'HEAD')).not.toBe(main);
  });
});
