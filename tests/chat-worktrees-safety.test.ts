import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { carrySession } from '../src/agent/session-carry.js';
import { encodeProjectDir } from '../src/agent/runtime/claude/claude-sessions.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { type ScratchSweepInput, insideFolder, makeScratchProject, scratchSweep } from '../src/workspaces/scratch-projects.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/** `git worktree repair` fails while this is set (a kept project whose worktrees git can't find again). */
let repairFails = false;
vi.mock('../src/workspaces/git.js', async (importOriginal) => {
  const git = await importOriginal<typeof import('../src/workspaces/git.js')>();
  return {
    ...git,
    git: async (cwd: string, args: readonly string[], ...rest: unknown[]) => {
      if (repairFails && args[0] === 'worktree' && args[1] === 'repair') throw new Error('repair failed');
      return (git.git as (...a: unknown[]) => Promise<string>)(cwd, args, ...rest);
    },
  };
});

const tmp = (name: string) => realpathSync(mkdtempSync(path.join(os.tmpdir(), `beluga-${name}-`)));

describe('a chat’s session, carried between its folders', () => {
  // Not on Windows: POSIX paths in the fixtures.
  it.skipIf(process.platform === 'win32')('replaces an older copy left where it ran before, never a newer one', () => {
    const config = tmp('cc');
    const file = (dir: string) => path.join(config, 'projects', encodeProjectDir(dir), 'abc-123.jsonl');
    for (const dir of ['/chats/c1', '/wt/fix']) mkdirSync(path.dirname(file(dir)), { recursive: true });
    // It ran in the chat's folder, then in its worktree (the copy there grew), and the worktree merged: back to the chat's folder.
    writeFileSync(file('/chats/c1'), 'turn 1\n');
    writeFileSync(file('/wt/fix'), 'turn 1\nturn 2\nturn 3\n');
    utimesSync(file('/chats/c1'), new Date(1_000_000), new Date(1_000_000));
    expect(carrySession('abc-123', '/wt/fix', '/chats/c1', config)).toBe(true);
    expect(readFileSync(file('/chats/c1'), 'utf8')).toBe('turn 1\nturn 2\nturn 3\n');
    // The one there is newer: it stays.
    writeFileSync(file('/chats/c1'), 'turn 1\nturn 2\nturn 3\nturn 4\n');
    utimesSync(file('/wt/fix'), new Date(1_000_000), new Date(1_000_000));
    expect(carrySession('abc-123', '/wt/fix', '/chats/c1', config)).toBe(true);
    expect(readFileSync(file('/chats/c1'), 'utf8')).toMatch(/turn 4/);
  });
});

describe('the scratch sweep', () => {
  const DAY = 86_400_000;
  const entry = (over: Partial<ScratchSweepInput>): ScratchSweepInput => ({ root: '/s/a', at: 0, lastActive: 0, hasRemote: false, unpushed: false, inScratchHome: true, ...over });

  it('never archives or deletes a folder outside Beluga’s scratch folder', () => {
    expect(scratchSweep([entry({ inScratchHome: false })], 31 * DAY)).toEqual([]);
    expect(scratchSweep([entry({ inScratchHome: false, archivedAt: 0 })], 90 * DAY)).toEqual([]);
    expect(insideFolder('/Users/k/Beluga/scratch', '/Users/k/Beluga/scratch/csv-tool')).toBe(true);
    expect(insideFolder('/Users/k/Beluga/scratch', '/Users/k/Beluga/scratch')).toBe(false);
    expect(insideFolder('/Users/k/Beluga/scratch', '/Users/k/Projects/app')).toBe(false);
    expect(insideFolder('/Users/k/Beluga/scratch', '/Users/k/Beluga/scratch-other/x')).toBe(false);
  });

  it('never deletes one with worktrees still there: it asks', () => {
    expect(scratchSweep([entry({ archivedAt: 0, inUse: true })], 90 * DAY)).toEqual([{ root: '/s/a', act: 'ask' }]);
  });
});

describe('a new scratch project’s folder', () => {
  it('is never one that is there already, and a failure never deletes one it didn’t make', async () => {
    const parent = tmp('scratch');
    const taken = path.join(parent, 'csv-tool');
    mkdirSync(taken);
    writeFileSync(path.join(taken, 'work.txt'), 'another chat’s work');
    await expect(makeScratchProject(taken, 'csv-tool', 'A CSV tool')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(path.join(taken, 'work.txt'), 'utf8')).toBe('another chat’s work');
    expect(existsSync(path.join(taken, '.git'))).toBe(false);
  });
});

describe('keeping a scratch project', () => {
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

  it('stays a project where it moved to when git can’t repair its worktrees', async () => {
    const base = tmp('keep');
    const root = path.join(base, 'scratch', 'csv-tool');
    mkdirSync(root, { recursive: true });
    sh(root, 'init', '-b', 'main');
    writeFileSync(path.join(root, 'README.md'), '# csv-tool\n');
    sh(root, 'add', '.');
    sh(root, 'commit', '-m', 'Start');
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [root], hidden: [], scratch: [{ root, at: 1 }] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    const project = mgr.list.find((p) => p.root === root)!;
    const wt = await mgr.createWorktree(project.id, 'first');
    const to = path.join(base, 'Projects', 'csv-tool');
    repairFails = true;
    try {
      expect(await mgr.moveProjectFolder(root, to)).toBe(false);
    } finally {
      repairFails = false;
    }
    expect(existsSync(root)).toBe(false);
    expect(mgr.list.some((p) => p.root === realpathSync(to))).toBe(true);
    expect(store.loadConfig().projects).toEqual([realpathSync(to)]);
    expect(store.loadConfig().scratch).toEqual([]);
    expect(mgr.find(wt.id)?.projectRoot).toBe(realpathSync(to));
  });
});
