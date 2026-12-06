import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { branchState, pushMainStep } from '../src/core/branch-state.js';
import { defaultLineOf } from '../packages/mac/src/views/project/home-model.js';
import { isSyncMainCommand } from '../src/agent/sync-main.js';
import { type CmRunner, PLASTIC_MARK, type PlasticReview, parseStatusHeader, pendingInPlastic, plasticCheckin, plasticReviewStatus, plasticStatus, plasticUpdate, repSpecOf, requestPlasticReview, reviewBranchName, toCheckIn } from '../src/workspaces/plastic.js';
import { initProject } from '../src/workspaces/new-project.js';
import { pushWords } from '../src/workspaces/push-main.js';
import type { Project, ProjectSync, Workspace } from '../src/workspaces/types.js';

/**
 * Plastic SCM in GitHub's place: a main folder that is a Plastic workspace and a local git
 * repository. Real git; cm is a fake that records what it was asked.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString().trim();

let repo: string;

function commit(file: string, text: string | null): void {
  if (text === null) rmSync(path.join(repo, file));
  else writeFileSync(path.join(repo, file), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', `change ${file}`);
}

/** A fake cm: `answers` per subcommand (a function may change files, as cm update does). */
function fakeCm(answers: Record<string, string | ((cwd: string, args: readonly string[]) => string) | Error>): { cm: CmRunner; calls: { cwd: string; args: readonly string[]; input?: string }[] } {
  const calls: { cwd: string; args: readonly string[]; input?: string }[] = [];
  const all: typeof answers = { status: '/main@game@cloud (cs:61 - head)\n', ...answers };
  const cm: CmRunner = async (cwd, args, input) => {
    calls.push({ cwd, args, ...(input !== undefined ? { input } : {}) });
    const a = all[sub(args)];
    if (a instanceof Error) throw a;
    return typeof a === 'function' ? a(cwd, args) : (a ?? '');
  };
  return { cm, calls };
}

/** "partial switch" → "switch": the subcommand a fake answer is kept under. */
const sub = (args: readonly string[]): string => (args[0] === 'partial' ? args[1] : args[0]) ?? '';

/** A fake Gluon `cm partial switch|configure`: "-/" unloads every file, "+/path" loads it when `branch` has it. */
const gluon = (dir: string, branch: Record<string, string>) => (_cwd: string, args: readonly string[]): string => {
  if (args.includes('-/')) for (const f of filesIn(dir)) rmSync(path.join(dir, f));
  for (const a of args.filter((x) => x.startsWith('+/'))) {
    const f = a.slice(2);
    if (branch[f] === undefined) continue;
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), branch[f]);
  }
  return '';
};

/** Every file in the review workspace outside Plastic's own folder. */
const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((f) => f.replaceAll('\\', '/')).filter((f) => !f.startsWith('.plastic') && statSync(path.join(dir, f)).isFile()).sort();

/** Commands that change a workspace: never run in the main folder for a review. */
const WRITES = new Set(['undo', 'branch', 'switch', 'configure', 'checkout', 'checkin', 'update', 'merge']);

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 'T');
  mkdirSync(path.join(repo, '.plastic'));
  writeFileSync(path.join(repo, '.gitignore'), '.plastic/\n');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  writeFileSync(path.join(repo, 'c.txt'), 'gone soon\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'start');
});

describe('reading cm', () => {
  it('reads the branch, the changeset and whether it is at head', () => {
    expect(parseStatusHeader('/main@game@cloud (cs:1057 - head)\n')).toEqual({ branch: '/main', changeset: 1057, atHead: true });
    expect(parseStatusHeader('/main/task@game@localhost:8084 (cs:12)')).toEqual({ branch: '/main/task', changeset: 12, atHead: false });
    expect(parseStatusHeader('cs:1050@game@cloud (head:1051)')).toEqual({ changeset: 1050, atHead: false });
    expect(parseStatusHeader('nothing here')).toEqual({});
  });

  it('counts the changed items cm status lists', () => {
    expect(pendingInPlastic('/main@game@cloud (cs:3 - head)\n')).toBe(0);
    expect(pendingInPlastic('/main@game@cloud (cs:3 - head)\n\nChanged\n  Status   Size   Path\n  Changed  1 KB   src/a.cs\n')).toBeGreaterThan(0);
  });
});

describe('check in (Push main on a Plastic project)', () => {
  it('checks in only the files main’s commits changed, with their subjects', async () => {
    expect(await toCheckIn(repo, 'main')).toBe(0);
    commit('a.txt', 'two\n');
    commit('b.txt', 'new\n');
    commit('c.txt', null);
    writeFileSync(path.join(repo, 'mine.txt'), 'being edited\n');
    expect(await toCheckIn(repo, 'main')).toBe(3);
    const { cm, calls } = fakeCm({ checkin: 'Created changeset cs:58@game@cloud' });
    const out = await plasticCheckin(repo, 'main', '/main', cm);
    expect(out).toMatchObject({ kind: 'pushed', commits: 3, upstream: 'Plastic /main as cs:58' });
    expect(pushWords(out).text).toMatch(/^Checked in 3 commits/);
    const sent = calls.find((c) => c.args[0] === 'checkin')!;
    // A new file's new folder goes in with it.
    expect(sent.args).toEqual(expect.arrayContaining(['checkin', '-', '--all', '--private', '--dependencies']));
    expect(sent.args.find((a) => a.startsWith('-c='))).toContain('change b.txt');
    expect(sent.input!.split('\n').map((f) => path.basename(f)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(git(repo, 'rev-parse', PLASTIC_MARK)).toBe(git(repo, 'rev-parse', 'main'));
    expect(await toCheckIn(repo, 'main')).toBe(0);
  });

  it('sends a file name with letters outside English as an argument, never on stdin, where cm would drop it', async () => {
    mkdirSync(path.join(repo, 'görev'));
    writeFileSync(path.join(repo, 'görev', 'düzeltme.txt'), 'x\n');
    writeFileSync(path.join(repo, 'plain.txt'), 'y\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'Names');
    const { cm, calls } = fakeCm({ checkin: 'Created changeset cs:59@game@cloud' });
    expect(await plasticCheckin(repo, 'main', '/main', cm)).toMatchObject({ kind: 'pushed' });
    const sent = calls.find((c) => c.args[0] === 'checkin')!;
    expect(sent.input).toBeUndefined();
    expect(sent.args).not.toContain('-');
    expect(sent.args).toEqual(expect.arrayContaining([path.join(repo, 'görev', 'düzeltme.txt'), path.join(repo, 'plain.txt')]));
  });

  it('leaves files you are editing in the main folder alone', async () => {
    await toCheckIn(repo, 'main');
    commit('a.txt', 'two\n');
    writeFileSync(path.join(repo, 'a.txt'), 'three, not committed\n');
    const { cm, calls } = fakeCm({});
    expect(await plasticCheckin(repo, 'main', '/main', cm)).toMatchObject({ kind: 'dirty', files: ['a.txt'] });
    expect(calls).toEqual([]);
  });

  it('hands newer changesets on the same files back as a conflict, and keeps the commits to check in', async () => {
    await toCheckIn(repo, 'main');
    commit('a.txt', 'two\n');
    const { cm } = fakeCm({ checkin: new Error('The workspace is not at the head of the branch. Please update first.') });
    expect(await plasticCheckin(repo, 'main', '/main', cm)).toMatchObject({ kind: 'conflict', files: ['a.txt'] });
    expect(await toCheckIn(repo, 'main')).toBe(1);
  });

  it('never checks in while the main folder’s workspace is on another Plastic branch', async () => {
    git(repo, 'config', 'beluga.plasticBranch', '/main');
    await toCheckIn(repo, 'main');
    commit('a.txt', 'three\n');
    const moved = fakeCm({ status: '/main/spike@game@cloud (cs:70 - head)\n' });
    expect(await plasticCheckin(repo, 'main', '/main/spike', moved.cm)).toMatchObject({ kind: 'rejected', message: expect.stringMatching(/on \/main\/spike, not \/main/) });
    expect(moved.calls.map((c) => c.args[0])).not.toContain('checkin');
    expect(await toCheckIn(repo, 'main')).toBe(1);
  });

  it('never checks in while the main folder’s workspace is on a changeset, not a branch', async () => {
    await toCheckIn(repo, 'main');
    commit('a.txt', 'three\n');
    const onChangeset = fakeCm({ status: 'cs:50@game@cloud (head:51)\n' });
    expect(await plasticCheckin(repo, 'main', undefined, onChangeset.cm)).toMatchObject({ kind: 'rejected', message: expect.stringMatching(/isn’t on a branch/) });
    expect(onChangeset.calls.map((c) => c.args[0])).not.toContain('checkin');
  });

  it('has nothing to check in when main matches Plastic', async () => {
    await toCheckIn(repo, 'main');
    expect(await plasticCheckin(repo, 'main', '/main', fakeCm({}).cm)).toMatchObject({ kind: 'nothing' });
  });
});

describe('update (Update main on a Plastic project)', () => {
  it('commits what cm update brought in on main', async () => {
    await toCheckIn(repo, 'main');
    const { cm } = fakeCm({ update: (cwd) => (writeFileSync(path.join(cwd, 'a.txt'), 'from a teammate\n'), 'Updated to cs:60') });
    expect(await plasticUpdate(repo, 'main', '/main', cm)).toMatchObject({ kind: 'updated', commits: 1, upstream: 'Plastic /main' });
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('Update from Plastic /main (cs:60)');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(await toCheckIn(repo, 'main')).toBe(0);
  });

  it('says up to date when nothing came in', async () => {
    await toCheckIn(repo, 'main');
    expect(await plasticUpdate(repo, 'main', '/main', fakeCm({ update: '' }).cm)).toMatchObject({ kind: 'up_to_date' });
  });

  it('asks to check in first, and never updates over uncommitted changes', async () => {
    await toCheckIn(repo, 'main');
    commit('a.txt', 'two\n');
    const first = fakeCm({});
    expect(await plasticUpdate(repo, 'main', '/main', first.cm)).toMatchObject({ kind: 'failed', message: expect.stringMatching(/check it in first/) });
    git(repo, 'update-ref', PLASTIC_MARK, 'main');
    writeFileSync(path.join(repo, 'a.txt'), 'editing\n');
    expect(await plasticUpdate(repo, 'main', '/main', first.cm)).toMatchObject({ kind: 'failed', message: expect.stringMatching(/uncommitted/) });
    expect(first.calls).toEqual([]);
  });

  it('moves the mark when Plastic and git both have nothing pending (brought together by hand)', async () => {
    await toCheckIn(repo, 'main');
    commit('a.txt', 'two\n');
    const line = await plasticStatus(repo, 'main', fakeCm({ status: '/main@game@cloud (cs:61 - head)\n' }).cm);
    expect(line).toMatchObject({ branch: '/main', changeset: 61, atHead: true, toCheckIn: 0 });
    commit('a.txt', 'three\n');
    const pending = await plasticStatus(repo, 'main', fakeCm({ status: '/main@game@cloud (cs:61 - head)\nChanged\n  Changed  a.txt\n' }).cm);
    expect(pending.toCheckIn).toBe(1);
    expect((await plasticStatus(repo, 'main', fakeCm({ status: new Error('cm: no server') }).cm)).error).toMatch(/no server/);
  });
});

describe('the rest of Beluga on a Plastic project', () => {
  const sync = (over: Partial<ProjectSync> = {}): ProjectSync => ({ branch: 'main', local: true, ahead: 0, behind: 0, onDefault: true, dirty: 0, ...over });

  it('offers Check In as Push main’s step only when main has commits Plastic lacks', () => {
    expect(pushMainStep(sync(), 'main', { toCheckIn: 2, branch: '/main' })).toMatchObject({ count: 2, upstream: 'Plastic /main', step: { id: 'push_main', label: 'Check In main to Plastic' } });
    expect(pushMainStep(sync(), 'main', { toCheckIn: 0 })).toBeUndefined();
    expect(pushMainStep(sync(), 'dev', { toCheckIn: 2 })).toBeUndefined();
  });

  it('says how main stands with Plastic on the project home', () => {
    expect(defaultLineOf(sync(), { toCheckIn: 2, branch: '/main' })).toMatchObject({ label: '2 commits not checked in to Plastic /main', tone: 'info' });
    expect(defaultLineOf(sync(), { toCheckIn: 0, atHead: false })).toMatchObject({ label: 'Plastic has newer changesets' });
    expect(defaultLineOf(sync(), { toCheckIn: 0, atHead: true, branch: '/main' })).toMatchObject({ label: 'Up to date with Plastic /main', tone: 'ok' });
  });

  it('lets a sync run use Plastic’s safe commands only in a Plastic workspace', () => {
    const scope = { branch: 'main', upstream: 'Plastic /main', plastic: true };
    expect(isSyncMainCommand('cm update', scope)).toBe(true);
    expect(isSyncMainCommand('cm checkin a.txt --all -c "fix"', scope)).toBe(true);
    expect(isSyncMainCommand('git commit -m "Update from Plastic" -- a.txt', scope)).toBe(true);
    expect(isSyncMainCommand('git commit -m "Update from Plastic"', scope)).toBe(false);
    expect(isSyncMainCommand('cm undo a.txt', scope)).toBe(false);
    // Files only: never the folder, a folder in it, a path out of it, a root or a pattern.
    const folders = { ...scope, folder: (p: string) => p === 'src' };
    for (const p of ['.', '.\\', './', '..', '../x.cs', '/', '/etc/x', 'C:\\game\\a.cs', '*', "'*.cs'", 'src/', 'src', ':(glob)*']) {
      expect(isSyncMainCommand(`git add ${p}`, folders)).toBe(false);
      expect(isSyncMainCommand(`git commit -m x -- ${p}`, folders)).toBe(false);
      expect(isSyncMainCommand(`cm checkin ${p} -c "x"`, folders)).toBe(false);
    }
    // Never everything pending: your own edits in the main folder stay out of git and Plastic.
    expect(isSyncMainCommand('cm checkin --all --private -c "fix"', scope)).toBe(false);
    expect(isSyncMainCommand('cm checkin . --all', scope)).toBe(false);
    expect(isSyncMainCommand('cm checkin - --all', scope)).toBe(false);
    expect(isSyncMainCommand('cm merge br:/main/x', scope)).toBe(false);
    expect(isSyncMainCommand('git add a.txt b.txt', scope)).toBe(true);
    expect(isSyncMainCommand('git add -A', scope)).toBe(false);
    expect(isSyncMainCommand('git add .', scope)).toBe(false);
    expect(isSyncMainCommand('git add -A', { branch: 'main', upstream: 'origin/main' })).toBe(true);
    expect(isSyncMainCommand('cm update', { branch: 'main', upstream: 'origin/main' })).toBe(false);
  });

  it('sets up git in a Plastic workspace with each ignoring the other', async () => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-init-')));
    mkdirSync(path.join(dir, '.plastic'));
    writeFileSync(path.join(dir, '.plastic', 'plastic.workspace'), 'game\n');
    writeFileSync(path.join(dir, 'Main.cs'), 'class Main {}\n');
    await initProject(dir);
    expect(readFileSync(path.join(dir, '.gitignore'), 'utf8')).toContain('.plastic/');
    expect(readFileSync(path.join(dir, 'ignore.conf'), 'utf8')).toMatch(/^\.git$/m);
    expect(git(dir, 'ls-files')).not.toContain('.plastic');
    expect(existsSync(path.join(dir, '.git'))).toBe(true);
  });
});

describe('Plastic code reviews', () => {
  const STATUS = '/main@game@cloud (cs:61 - head)\n';

  it('names the review branch and reads the repository from cm status', () => {
    expect(reviewBranchName('/main', 'beluga/abc-5 plastic')).toBe('/main/beluga-abc-5-plastic');
    // Names a task or a person may choose: any language, Plastic-style, or nothing usable.
    expect(reviewBranchName('/main', 'görev/düzeltme')).toBe('/main/görev-düzeltme');
    expect(reviewBranchName('/main/', 'SCM-123')).toBe('/main/SCM-123');
    expect(reviewBranchName('/main', '//')).toBe('/main/beluga-review');
    expect(repSpecOf(STATUS)).toBe('game@cloud');
    expect(repSpecOf('cs:50@game@localhost:8084 (head:51)')).toBe('game@localhost:8084');
    expect(repSpecOf('nothing')).toBeUndefined();
  });

  it('checks a worktree’s changes in to its own branch in a second workspace and opens a review, leaving the worktree and the main folder alone', async () => {
    const wt = path.join(repo, '..', `${path.basename(repo)}-wt`);
    git(repo, 'worktree', 'add', '-q', '-b', 'beluga/task', wt);
    writeFileSync(path.join(wt, 'a.txt'), 'two\n');
    rmSync(path.join(wt, 'c.txt'));
    mkdirSync(path.join(wt, 'sub'));
    writeFileSync(path.join(wt, 'sub', 'n.txt'), 'new\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-qm', 'Task work');
    const dir = path.join(repo, '..', `${path.basename(repo)}-review`);
    // The branch on Plastic: far more than the review changes (a Unity project's assets).
    const onPlastic = { 'a.txt': 'one\n', 'c.txt': 'gone soon\n', 'Assets/big.png': 'x'.repeat(1000) };
    const { cm, calls } = fakeCm({
      // A new workspace downloads nothing until it's switched.
      workspace: () => (mkdirSync(path.join(dir, '.plastic'), { recursive: true }), ''),
      switch: gluon(dir, onPlastic),
      checkin: 'Created changeset cs:70@game@cloud\n',
      codereview: '12\n',
    });
    const opts = { root: repo, ws: wt, gitBranch: 'beluga/task', into: 'main', title: 'Task work', dir };
    const out = await requestPlasticReview(opts, cm);
    expect(out).toMatchObject({ kind: 'opened', review: { id: 12, branch: '/main/beluga-task', changeset: 70, status: 'Under review' } });
    // The main folder is only asked; the check-in goes to the review's own new branch.
    expect(calls.filter((c) => c.cwd === repo).every((c) => !WRITES.has(sub(c.args)))).toBe(true);
    const made = calls.find((c) => sub(c.args) === 'branch')!.args[2];
    expect(calls.find((c) => sub(c.args) === 'switch')!.args[2]).toBe(made);
    expect(calls.findIndex((c) => sub(c.args) === 'switch')).toBeLessThan(calls.findIndex((c) => sub(c.args) === 'checkin'));
    // Only the files the review changes are in its workspace.
    expect(filesIn(dir)).toEqual(['a.txt', 'sub/n.txt']);
    expect(readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('two\n');
    expect(readFileSync(path.join(dir, 'sub', 'n.txt'), 'utf8')).toBe('new\n');
    expect(calls.find((c) => sub(c.args) === 'checkin')?.input?.split('\n').sort()).toEqual(['a.txt', 'c.txt', path.join('sub', 'n.txt')].map((f) => path.join(dir, f)).sort());
    expect(git(wt, 'status', '--porcelain')).toBe('');

    if (out.kind !== 'opened') throw new Error('not opened');
    expect(await requestPlasticReview({ ...opts, review: out.review }, cm)).toMatchObject({ kind: 'nothing' });
    writeFileSync(path.join(wt, 'a.txt'), 'three\n');
    git(wt, 'commit', '-qam', 'More');
    onPlastic['a.txt'] = 'two\n'; // the review's branch, as checked in
    calls.length = 0;
    const again = await requestPlasticReview({ ...opts, review: out.review }, cm);
    expect(again).toMatchObject({ kind: 'updated', review: { id: 12, head: git(wt, 'rev-parse', 'HEAD') } });
    // An update makes no new branch, and loads only what changed since the last check-in.
    expect(calls.some((c) => sub(c.args) === 'branch')).toBe(false);
    expect(filesIn(dir)).toEqual(['a.txt']);
    expect(readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('three\n');
  });

  it('never undoes what is newer on Plastic /main than the worktree’s base, and refuses when the same lines changed', async () => {
    const M = '1\n2\n3\n4\n5\n6\n7\n8\n';
    commit('m.txt', M);
    const wt = path.join(repo, '..', `${path.basename(repo)}-wt3`);
    git(repo, 'worktree', 'add', '-q', '-b', 'beluga/old', wt);
    writeFileSync(path.join(wt, 'm.txt'), M.replace('2\n', 'two\n'));
    git(wt, 'commit', '-qam', 'Task work');
    const dir = path.join(repo, '..', `${path.basename(repo)}-review3`);
    mkdirSync(path.join(dir, '.plastic'), { recursive: true });
    const review = (teammate: string) => {
      const made = fakeCm({ switch: () => (writeFileSync(path.join(dir, 'm.txt'), teammate), ''), checkin: 'Created changeset cs:72@game@cloud\n', codereview: '14\n' });
      return { made, out: requestPlasticReview({ root: repo, ws: wt, gitBranch: 'beluga/old', into: 'main', title: 'Task work', dir }, made.cm) };
    };
    // A teammate changed line 7 on /main since: the review has both.
    const kept = review(M.replace('7\n', 'seven\n'));
    expect(await kept.out).toMatchObject({ kind: 'opened' });
    expect(readFileSync(path.join(dir, 'm.txt'), 'utf8')).toBe(M.replace('2\n', 'two\n').replace('7\n', 'seven\n'));
    // They changed line 2 too: nothing is checked in.
    const clash = review(M.replace('2\n', 'deux\n'));
    expect(await clash.out).toMatchObject({ kind: 'failed', message: expect.stringMatching(/same lines/) });
    expect(clash.made.calls.map((c) => sub(c.args))).not.toContain('checkin');
  });

  it('never checks in onto a Plastic branch that already exists: a new review gets a name of its own', async () => {
    const wt = path.join(repo, '..', `${path.basename(repo)}-wt2`);
    git(repo, 'worktree', 'add', '-q', '-b', 'SCM-123', wt);
    writeFileSync(path.join(wt, 'a.txt'), 'two\n');
    git(wt, 'commit', '-qam', 'Fix');
    const dir = path.join(repo, '..', `${path.basename(repo)}-review2`);
    mkdirSync(path.join(dir, '.plastic'), { recursive: true });
    writeFileSync(path.join(dir, 'a.txt'), 'one\n');
    const taken = new Set(['br:/main/SCM-123', 'br:/main/SCM-123-2']);
    const { cm, calls } = fakeCm({ status: STATUS, checkin: 'Created changeset cs:71@game@cloud\n', codereview: '13\n' });
    const picky: CmRunner = async (cwd, args, input) => {
      if (args[0] === 'branch' && taken.has(args[2] ?? '')) throw new Error(`The branch ${args[2]} already exists`);
      return cm(cwd, args, input);
    };
    const out = await requestPlasticReview({ root: repo, ws: wt, gitBranch: 'SCM-123', into: 'main', title: 'Fix', dir }, picky);
    expect(out).toMatchObject({ kind: 'opened', review: { branch: '/main/SCM-123-3' } });
    expect(calls.filter((c) => sub(c.args) === 'switch').map((c) => c.args[2])).toEqual(['br:/main/SCM-123-3']);
  });

  it('reads a review’s state, and keeps the last one when Plastic can’t be asked', async () => {
    const review: PlasticReview = { id: 12, branch: '/main/beluga-task', head: 'abc', status: 'Under review' };
    expect(await plasticReviewStatus(repo, review, fakeCm({ find: 'Rework required\n' }).cm)).toMatchObject({ status: 'Rework required' });
    expect(await plasticReviewStatus(repo, review, fakeCm({ find: new Error('no server') }).cm)).toMatchObject({ status: 'Under review', error: 'no server' });
  });

  describe('on the branch control', () => {
    const ws = (over: Partial<Workspace> = {}): Workspace => ({ id: 'w1', projectRoot: '/r', projectId: 'p1', name: 'w', path: '/r/w', kind: 'worktree', createdAt: 0, branch: 'beluga/task', base: 'main', external: false, status: { changed: 0, ahead: 2, behind: 0 }, ...over });
    const at = (w: Workspace) => {
      const project: Project = { id: 'p1', name: 'game', root: '/r', base: 'main', workspaces: [w], sync: { branch: 'main', local: true, ahead: 0, behind: 0, onDefault: true, dirty: 0 }, plastic: { toCheckIn: 0, branch: '/main' } };
      return branchState({ projects: [project], gh: true, prs: {}, conflicts: {} }, w)!;
    };
    const review = (over: Partial<PlasticReview> = {}): PlasticReview => ({ id: 12, branch: '/main/beluga-task', head: 'abc', status: 'Under review', ...over });

    it('offers Request Plastic Review once there are commits', () => {
      expect(at(ws()).steps.map((s) => s.id)).toEqual(['merge', 'plastic_review', 'land_on']);
      expect(at(ws()).steps[1]?.label).toBe('Request Plastic Review');
      expect(at(ws({ status: { changed: 1, ahead: 0, behind: 0 } })).steps.map((s) => s.id)).not.toContain('plastic_review');
    });

    it('shows the review’s state, and Update first when commits aren’t in it', () => {
      expect(at(ws({ plasticReview: review() }))).toMatchObject({ kind: 'review', label: 'In review' });
      expect(at(ws({ plasticReview: review({ status: 'Reviewed' }) }))).toMatchObject({ kind: 'ready', tone: 'ok' });
      expect(at(ws({ plasticReview: review({ status: 'Rework required' }) }))).toMatchObject({ kind: 'changes_requested' });
      const behind = at(ws({ plasticReview: review(), status: { changed: 0, ahead: 3, behind: 0, unpushed: 1 } }));
      expect([behind.kind, behind.steps[0]?.label]).toEqual(['not_pushed', 'Update Plastic Review']);
      expect(at(ws({ plasticReview: review(), status: { changed: 0, ahead: 2, behind: 0, landed: true } })).kind).toBe('merged');
    });
  });
});
