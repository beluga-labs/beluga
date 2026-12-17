import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCommitAppend } from '../src/agent/prompt.js';
import { CARRY_MAX_FILES, checkCarrySize } from '../src/workspaces/carried.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/**
 * B2-57: a task started with a workspace's local changes has them as local changes of its own.
 * They are never committed or checked in on their own account; the ones the task changes are.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (name: string): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), `beluga-carried-${name}-`)));
  dirs.push(d);
  return d;
};
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trimEnd();
const write = (dir: string, rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};
const read = (dir: string, rel: string): string => readFileSync(path.join(dir, rel), 'utf8');

describe('a git task started with the main folder’s local changes', () => {
  async function project() {
    const base = tmp('git');
    const dir = path.join(base, 'code', 'app');
    mkdirSync(dir, { recursive: true });
    sh(dir, 'init', '-q', '-b', 'main');
    sh(dir, 'config', 'user.email', 't@t');
    sh(dir, 'config', 'user.name', 'Tess');
    sh(dir, 'config', 'core.autocrlf', 'false');
    write(dir, '.gitignore', 'ignored.log\n');
    for (const f of ['a.txt', 'b.txt', 'gone.txt', 'old.txt']) write(dir, f, `${f} one\ntwo\nthree\n`);
    sh(dir, 'add', '.');
    sh(dir, 'commit', '-qm', 'init');
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
    const manager = new WorkspaceManager(store);
    await manager.refresh();
    return { dir, manager, id: manager.list.find((p) => p.root)!.id };
  }

  /** Local work of every kind in the main folder: staged, not staged, new, deleted, moved, a secret and an ignored file. */
  function dirty(dir: string): void {
    write(dir, 'a.txt', 'a.txt ONE\ntwo\nthree\n');
    sh(dir, 'add', 'a.txt');
    write(dir, 'b.txt', 'b.txt one\ntwo\nTHREE\n');
    write(dir, 'sub/new.txt', 'new\n');
    rmSync(path.join(dir, 'gone.txt'));
    sh(dir, 'mv', 'old.txt', 'moved.txt');
    write(dir, 'server.pem', 'KEY\n');
    write(dir, 'ignored.log', 'log\n');
  }

  it('they arrive as uncommitted work, the main folder is untouched, and no secret or ignored file comes', async () => {
    const { dir, manager, id } = await project();
    dirty(dir);
    const before = sh(dir, 'status', '--porcelain');
    const carry = await manager.prepareCarry(id);
    expect([...carry.paths].sort()).toEqual(['a.txt', 'b.txt', 'gone.txt', 'moved.txt', 'old.txt', 'sub/new.txt']);
    expect(carry.skipped).toEqual(['server.pem']);
    const ws = await manager.createWorktree(id, 'the task', 'main');
    const files = await carry.lay(ws.id);
    expect(files).toHaveLength(6);

    expect(read(ws.path, 'a.txt')).toBe('a.txt ONE\ntwo\nthree\n');
    expect(read(ws.path, 'b.txt')).toBe('b.txt one\ntwo\nTHREE\n');
    expect(read(ws.path, 'sub/new.txt')).toBe('new\n');
    expect(read(ws.path, 'moved.txt')).toBe('old.txt one\ntwo\nthree\n');
    expect(existsSync(path.join(ws.path, 'gone.txt'))).toBe(false);
    expect(existsSync(path.join(ws.path, 'old.txt'))).toBe(false);
    expect(existsSync(path.join(ws.path, 'server.pem'))).toBe(false);
    expect(existsSync(path.join(ws.path, 'ignored.log'))).toBe(false);
    // Local changes, not a commit: nothing on the branch, nothing staged.
    expect(sh(ws.path, 'rev-list', '--count', 'main..HEAD')).toBe('0');
    expect(sh(ws.path, 'diff', '--cached', '--name-only')).toBe('');
    expect(sh(dir, 'status', '--porcelain')).toBe(before);
    expect(sh(dir, 'for-each-ref', 'refs/beluga/fork')).toBe('');
    // Its numbers: none of it is the task's own unfinished work.
    expect(manager.find(ws.id)?.status).toMatchObject({ changed: 0, carried: 6 });
  });

  it('Beluga’s commits leave them out, a merge is not blocked by them, and one the task changes goes in whole', async () => {
    const { dir, manager, id } = await project();
    write(dir, 'a.txt', 'a.txt ONE\ntwo\nthree\n');
    write(dir, 'sub/new.txt', 'new\n');
    const carry = await manager.prepareCarry(id);
    const ws = await manager.createWorktree(id, 'the task', 'main');
    await carry.lay(ws.id);

    // Only carried files: nothing to commit.
    expect(await manager.commitAll(ws.id, 'nothing')).toBe(false);
    write(ws.path, 'own.txt', 'mine\n');
    await manager.refresh();
    expect(manager.find(ws.id)?.status).toMatchObject({ changed: 1, carried: 2 });
    expect(await manager.commitAll(ws.id, 'The task’s work')).toBe(true);
    expect(sh(ws.path, 'show', '--name-only', '--format=', 'HEAD')).toBe('own.txt');
    expect(sh(ws.path, 'status', '--porcelain').split('\n').sort()).toEqual([' M a.txt', '?? sub/']);
    expect((await manager.review(ws.id)).files.map((f) => [f.path, f.carried]).sort()).toEqual([['a.txt', 'local'], ['own.txt', undefined], ['sub/new.txt', 'local']]);
    expect((await manager.mergePreview(ws.id)).uncommitted).toBe(0);

    // The task needs a.txt after all: it goes in whole, with what it came with.
    write(ws.path, 'a.txt', 'a.txt ONE\ntwo\nthree\nfour\n');
    expect(await manager.land(ws.id, 'Use a.txt')).toMatchObject({ ok: false, reason: 'dirty', files: ['a.txt'] });
    expect(sh(ws.path, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.txt');
    expect(sh(ws.path, 'show', 'HEAD:a.txt')).toBe('a.txt ONE\ntwo\nthree\nfour');
    expect((await manager.review(ws.id)).files.find((f) => f.path === 'a.txt')?.carried).toBe('taken');
    // What the task never needed is on no commit of its branch.
    expect(sh(ws.path, 'log', '--name-only', '--format=', 'main..HEAD').split('\n').filter(Boolean).sort()).toEqual(['a.txt', 'own.txt']);
    expect(read(ws.path, 'sub/new.txt')).toBe('new\n');
    expect(manager.find(ws.id)?.status).toMatchObject({ changed: 0, carried: 1 });
  });

  it('refuses with the reason before anything is made: an unknown source, changes that don’t apply, too many files', async () => {
    const { dir, manager, id } = await project();
    await expect(manager.prepareCarry(id, 'wt-nope')).rejects.toThrow(/No such workspace/);
    // Another task's local change builds on its own commit: it can't be laid where a new task starts.
    const other = await manager.createWorktree(id, 'other', 'main');
    write(other.path, 'a.txt', 'changed\ntwo\nthree\n');
    sh(other.path, 'commit', '-qam', 'theirs');
    write(other.path, 'a.txt', 'changed again\ntwo\nthree\n');
    const count = manager.list[0]!.workspaces.length;
    await expect(manager.prepareCarry(id, other.id)).rejects.toThrow(/don’t apply where the task starts \(main\).*a\.txt/s);
    expect(manager.list[0]!.workspaces).toHaveLength(count);
    expect(sh(dir, 'for-each-ref', 'refs/beluga/fork')).toBe('');
    // A change that does apply comes from another task as well.
    sh(other.path, 'checkout', '-q', '--', 'a.txt');
    write(other.path, 'b.txt', 'b.txt one\ntwo\n3\n');
    expect((await manager.prepareCarry(id, other.id)).paths).toEqual(['b.txt']);
    expect(() => checkCarrySize(dir, Array.from({ length: CARRY_MAX_FILES + 1 }, (_, i) => `f${i}`))).toThrow(/Too large/);
  });
});

describe('what the task’s agent is told', () => {
  const carried = { from: 'the main folder', paths: ['a.txt', 'sub/new.txt'] };

  it('names the carried files and says to commit only what its task needs', () => {
    const git = buildCommitAppend(undefined, undefined, undefined, undefined, carried);
    expect(git).toContain('- a.txt');
    expect(git).toContain('- sub/new.txt');
    expect(git).toMatch(/commit only the files your task needs/);
    expect(buildCommitAppend()).not.toMatch(/came along/);
  });

  it('a Plastic task is no longer told to check in everything', () => {
    const task = { branch: '/main/beluga-t', into: '/main' };
    const plastic = buildCommitAppend(undefined, undefined, undefined, task, carried);
    expect(plastic).not.toContain('`cm checkin --all --private -c=');
    expect(plastic).toMatch(/check in only the files your task needs/);
    expect(plastic).toContain('- a.txt');
    expect(buildCommitAppend(undefined, undefined, undefined, task)).toContain('`cm checkin --all --private -c=');
  });
});
