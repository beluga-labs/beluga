import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { git, tryGit } from './git.js';
import { findTool } from './pr.js';
import type { PushMainOutcome } from './push-main.js';
import type { PlasticLine } from './types.js';
import { type UpdateOutcome, defaultBranch, dirtyFiles } from './sync.js';

export type { PlasticLine };

/**
 * Plastic SCM (Unity Version Control) as a project's host, in GitHub's place. The project's
 * main folder is a Plastic workspace and a local git repository at once: Beluga's worktrees, merges
 * and history stay git (on this computer only), and Plastic is where work is shared. So:
 * - "Push main" checks in the commits main has that Plastic doesn't (only the files they changed);
 * - "Update main" runs `cm update` and commits what came in on main;
 * - the commit Plastic last matched is the ref PLASTIC_MARK.
 * Nothing here asks for a sign-in: cm uses the login the Plastic client already has.
 */

/** The last main commit that is in Plastic (checked in, or brought in by an update). */
export const PLASTIC_MARK = 'refs/beluga/plastic';

/** A folder is a Plastic workspace when it has Plastic's `.plastic` folder. */
export const isPlasticWorkspace = (dir: string): boolean => existsSync(path.join(dir, '.plastic'));

export type CmRunner = (cwd: string, args: readonly string[], input?: string) => Promise<string>;

/** Where cm is: on PATH, or the Windows installer's folder. */
function cmPath(): string {
  const found = findTool('cm');
  if (found) return found;
  const win = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PlasticSCM5', 'client', 'cm.exe');
  return process.platform === 'win32' && existsSync(win) ? win : 'cm';
}

export const runCm: CmRunner = (cwd, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(cmPath(), [...args], { cwd, timeout: CM_READS.has(args[0] ?? '') ? READ_MS : 10 * 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const code = (err as NodeJS.ErrnoException).code;
      reject(new Error(code === 'ENOENT' ? CM_MISSING : (stderr || stdout || err.message).trim()));
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input ?? '');
  });

/** A cm read (where a workspace stands, a query) gets this long: past it the server isn't answering. Anything else gets 10 minutes. */
export const READ_MS = 60_000;
const CM_READS = new Set(['status', 'find', 'wi', 'workspaceinfo', 'getstatus']);

export const CM_MISSING = 'Plastic’s cm command isn’t on this computer: install the Plastic SCM (Unity Version Control) client, then try again';

/**
 * The status line of `cm status --header`: "/main@repo@server (cs:57 - head)", or for a workspace
 * on a changeset "cs:50@repo@server (head:51)". Its exact layout varies between Plastic versions,
 * so only the branch, the changeset and "at head" are read.
 */
export function parseStatusHeader(out: string): Pick<PlasticLine, 'branch' | 'changeset' | 'atHead'> {
  const line = out.split('\n').map((l) => l.trim()).find((l) => /cs:\d+/.test(l)) ?? '';
  const branch = /^(\/[^@\s]*)@/.exec(line)?.[1];
  const changeset = Number(/cs:(\d+)/.exec(line)?.[1]);
  const head = /head:(\d+)/.exec(line)?.[1];
  const atHead = /-\s*head\b/.test(line) ? true : head !== undefined ? Number(head) === changeset : /\(cs:\d+\)/.test(line) ? false : undefined;
  return { ...(branch ? { branch } : {}), ...(Number.isFinite(changeset) ? { changeset } : {}), ...(atHead !== undefined ? { atHead } : {}) };
}

/** The new changeset in `cm checkin`'s output ("Created changeset cs:58@…"). */
export const checkedInAs = (out: string): number | undefined => {
  const n = /cs:(\d+)/.exec(out)?.[1];
  return n ? Number(n) : undefined;
};

/** Commits on `branch` since Plastic last matched it. No mark yet: main is taken as matching Plastic now. */
export async function toCheckIn(root: string, branch: string): Promise<number> {
  // One git call: the count fails only when there's no mark yet (or no branch, where update-ref fails too).
  const count = await tryGit(root, ['rev-list', '--count', `${PLASTIC_MARK}..refs/heads/${branch}`]);
  if (count === undefined) {
    // shortcut: the first time, main is assumed to be what Plastic has; a project whose git history ran ahead of Plastic before Beluga saw it checks those commits in by hand once.
    await tryGit(root, ['update-ref', PLASTIC_MARK, `refs/heads/${branch}`]);
    return 0;
  }
  return Number(count.trim()) || 0;
}

/** Where the Plastic branch the project shares main on is kept: the first one Beluga saw the main folder on. */
const BRANCH_KEY = 'beluga.plasticBranch';

/** The project's Plastic branch; `seen` becomes it when none is kept yet. */
export async function plasticBranchOf(root: string, seen?: string): Promise<string | undefined> {
  const kept = (await tryGit(root, ['config', '--get', BRANCH_KEY]))?.trim();
  if (kept || !seen) return kept || undefined;
  await tryGit(root, ['config', BRANCH_KEY, seen]);
  return seen;
}

/** Why main can't be exchanged with Plastic from this `cm status`: the main folder's workspace isn't on the project's branch. */
async function offBranch(root: string, status: string, then: string): Promise<string | undefined> {
  const on = parseStatusHeader(status).branch;
  const expected = await plasticBranchOf(root, on);
  if (!on) return `The main folder’s Plastic workspace isn’t on a branch (it’s on a changeset): switch it to ${expected ?? 'its branch'} in Plastic, then ${then}`;
  if (on !== expected) return `The main folder’s Plastic workspace is on ${on}, not ${expected}: switch it back in Plastic, then ${then}`;
  return undefined;
}

/** How many changed items `cm status` lists under its status line (0: the workspace matches its changeset). Section names ("Changed") and the column header aren't items. */
export const pendingInPlastic = (out: string): number => out.split('\n').map((l) => l.trim()).filter((l) => !/cs:\d+/.test(l) && !/^status\s/i.test(l) && l.split(/\s+/).length >= 2).length;

/**
 * Ask Plastic where the main folder stands (a "fetch": no files change). When Plastic and git both
 * have nothing pending and the workspace is at head, main is exactly what Plastic has: the mark
 * moves there (so main and Plastic brought together by hand, or by your agent, count as matching).
 */
export async function plasticStatus(root: string, branch: string, cm: CmRunner = runCm): Promise<PlasticLine> {
  let out: string;
  try {
    out = await cm(root, ['status']);
  } catch (err) {
    return { toCheckIn: await toCheckIn(root, branch), checkedAt: Date.now(), error: errText(err) };
  }
  const head = parseStatusHeader(out);
  const line = await defaultBranch(root, branch);
  if (head.atHead === true && line.onDefault && !line.dirty && !line.operation && !pendingInPlastic(out)) await tryGit(root, ['update-ref', PLASTIC_MARK, `refs/heads/${branch}`]);
  return { ...head, toCheckIn: await toCheckIn(root, branch), checkedAt: Date.now() };
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const lastLine = (s: string): string => s.trim().split('\n').filter(Boolean).at(-1) ?? s;

/** The longest path list sent to cm as arguments (Windows allows 32,767 characters for a whole command). */
const ARGS_MAX = 24_000;
/**
 * How paths go to `cm checkin`: on stdin ("-"), so a long list never hits the command line's limit.
 * cm reads stdin in the console's code page and silently drops a path with letters outside it
 * (checked with cm 11), so a list with any non-ASCII path goes as arguments, which arrive whole.
 */
export function cmPaths(paths: readonly string[]): { readonly args: readonly string[]; readonly input?: string } {
  if (paths.every((p) => /^[\x20-\x7e]*$/.test(p))) return { args: ['-'], input: paths.join('\n') };
  if (paths.reduce((n, p) => n + p.length + 3, 0) > ARGS_MAX) throw new Error('Too many files to check in at once with letters outside English in their names: check them in from the Plastic client');
  return { args: paths };
}
const label = (plastic: string | undefined): string => `Plastic ${plastic ?? ''}`.trim();
/** cm's words when others checked in to the same files since this workspace's changeset. */
const NEEDS_UPDATE = /not.{0,20}head|update.{0,40}(first|before)|merge (is )?(needed|required)|out of date|newer (version|revision)/i;

/**
 * Update main from Plastic: `cm update` in the main folder, then what came in becomes one commit on
 * main. Only from a clean main folder on main with nothing waiting to check in: anything else comes
 * back to decide about (the same outcomes as a git update).
 */
export async function plasticUpdate(root: string, base: string, plasticBranch?: string, cm: CmRunner = runCm): Promise<UpdateOutcome> {
  const line = await defaultBranch(root, base);
  const upstream = label(plasticBranch);
  if (line.operation) return { kind: 'busy', operation: line.operation };
  if (!line.onDefault) return { kind: 'failed', message: `The main folder is on ${line.current ?? 'a detached HEAD'}: switch it to ${line.branch}, then update from Plastic` };
  const pending = await toCheckIn(root, line.branch);
  if (pending) return { kind: 'failed', message: `${line.branch} has ${pending} commit${pending === 1 ? '' : 's'} not checked in to ${upstream}: check ${pending === 1 ? 'it' : 'them'} in first, then update` };
  const dirty = await dirtyFiles(root);
  if (dirty.length) return { kind: 'failed', message: `The main folder has ${dirty.length} uncommitted change${dirty.length === 1 ? '' : 's'} (${dirty.slice(0, 3).join(', ')}${dirty.length > 3 ? '…' : ''}). Commit or move them, then update from Plastic` };
  let out: string;
  try {
    const off = await offBranch(root, await cm(root, ['status', '--header']), 'update');
    if (off) return { kind: 'failed', message: off };
    out = await cm(root, ['update']);
  } catch (err) {
    return { kind: 'failed', message: `Couldn’t update from Plastic: ${lastLine(errText(err))}` };
  }
  const came = await dirtyFiles(root);
  if (!came.length) {
    await git(root, ['update-ref', PLASTIC_MARK, 'HEAD']);
    return { kind: 'up_to_date', branch: line.branch, upstream, ahead: 0 };
  }
  const at = checkedInAs(out);
  await git(root, ['add', '-A']);
  await git(root, ['commit', '--no-verify', '-m', `Update from ${upstream}${at ? ` (cs:${at})` : ''}`], 120_000);
  await git(root, ['update-ref', PLASTIC_MARK, 'HEAD']);
  return { kind: 'updated', branch: line.branch, upstream, commits: 1 };
}

/**
 * Push main to Plastic: check in the files the commits since PLASTIC_MARK changed (never anything
 * else you're editing in the main folder), with their subjects as the comment.
 */
export async function plasticCheckin(root: string, base: string, plasticBranch?: string, cm: CmRunner = runCm): Promise<PushMainOutcome> {
  const line = await defaultBranch(root, base);
  const upstream = label(plasticBranch);
  const branch = line.branch;
  if (line.operation) return { kind: 'busy', operation: line.operation };
  if (!line.onDefault) return { kind: 'elsewhere', branch, current: line.current ?? 'a detached HEAD' };
  const commits = await toCheckIn(root, branch);
  if (!commits) return { kind: 'nothing', branch, upstream };
  const range = `${PLASTIC_MARK}..refs/heads/${branch}`;
  const files = (await git(root, ['diff', '--name-only', '--no-renames', '-z', range])).split('\0').filter(Boolean);
  const editing = new Set(await dirtyFiles(root));
  const overlap = files.filter((f) => editing.has(f));
  if (overlap.length) return { kind: 'dirty', branch, upstream, files: overlap };
  if (!files.length) {
    await git(root, ['update-ref', PLASTIC_MARK, `refs/heads/${branch}`]);
    return { kind: 'nothing', branch, upstream };
  }
  const subjects = (await git(root, ['log', '--reverse', '--format=%s', range])).trim();
  const comment = subjects.length > 2000 ? `${subjects.slice(0, 1997)}…` : subjects;
  let out: string;
  try {
    // Never onto another branch: someone may have switched the main folder's workspace in the Plastic client.
    const off = await offBranch(root, await cm(root, ['status', '--header']), 'check in');
    if (off) return { kind: 'rejected', branch, upstream, message: off };
    // --dependencies: a new file's new folder goes in with it (cm refuses the file alone).
    const paths = cmPaths(files.map((f) => path.join(root, f)));
    out = await cm(root, ['checkin', ...paths.args, '--all', '--private', '--dependencies', `-c=${comment}`], paths.input);
  } catch (err) {
    const raw = errText(err);
    if (raw === CM_MISSING) return { kind: 'failed', message: raw };
    if (NEEDS_UPDATE.test(raw)) return { kind: 'conflict', branch, upstream, files };
    return { kind: 'rejected', branch, upstream, message: lastLine(raw) };
  }
  await git(root, ['update-ref', PLASTIC_MARK, `refs/heads/${branch}`]);
  const at = checkedInAs(out);
  return { kind: 'pushed', branch, upstream: at ? `${upstream} as cs:${at}` : upstream, commits, rebased: 0, plastic: true };
}

/** Lines a file should have, added when missing (git's .gitignore, Plastic's ignore.conf). */
function ensureLines(file: string, lines: readonly string[]): void {
  const had = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const have = new Set(had.split(/\r?\n/).map((l) => l.trim()));
  const missing = lines.filter((l) => !have.has(l));
  if (missing.length) appendFileSync(file, `${had && !had.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
}

/** git leaves Plastic's folder alone, and Plastic leaves git's (before git's first commit in a Plastic workspace). */
export function ignoreEachOther(root: string): void {
  ensureLines(path.join(root, '.gitignore'), ['.plastic/']);
  ensureLines(path.join(root, 'ignore.conf'), ['.git', '.beluga']);
}
