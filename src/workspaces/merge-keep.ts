import { type MergeResult, git, tryGit } from './git.js';
import { changedFiles } from './land.js';
import { stashApply, stashDrop, stashPush } from './sync.js';

/**
 * Merging while the main folder has uncommitted changes of your own. When none of them is in a
 * file the merge changes, they can't clash: they're set aside (a stash of tracked files, found
 * again by its hash), the merge runs, and they go straight back. When some are, nothing happens
 * and those files are named (move them to a worktree first).
 */

const nul = (out: string | undefined): string[] => (out ?? '').split('\0').filter(Boolean);

/** Tracked files with uncommitted changes in `dir` (untracked files never stop a merge). */
async function trackedChanges(dir: string): Promise<string[]> {
  return changedFiles(await git(dir, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=no']));
}

/** The main folder's changed files that merging `branch` into `into` changes too. */
export async function changesInTheWay(dir: string, branch: string, into: string): Promise<string[]> {
  const mine = await trackedChanges(dir);
  if (!mine.length) return [];
  // What the branch brings since it left `into` (three dots): the files the merge writes.
  const touched = new Set(nul(await git(dir, ['--no-optional-locks', 'diff', '--name-only', '-z', `${into}...${branch}`])));
  return [...new Set(mine.filter((f) => touched.has(f)))];
}

/** A merge that went, with the folder's own changes that didn't go back cleanly (kept in this stash). */
export type KeptMergeResult = MergeResult & { readonly stash?: string };

/**
 * Run `merge` (git.mergeInto) with the main folder's own changes set aside and put back after,
 * whatever happened. On the wrong branch, or with nothing changed, it just runs.
 */
export async function mergeKeepingChanges(dir: string, branch: string, target: string | undefined, merge: () => Promise<MergeResult>): Promise<KeptMergeResult> {
  const current = (await tryGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim();
  if ((target && current !== target) || !(await trackedChanges(dir)).length) return merge();
  const inTheWay = await changesInTheWay(dir, branch, target ?? 'HEAD');
  if (inTheWay.length) return { ok: false, reason: 'dirty', files: inTheWay };
  const stash = await stashPush(dir, `merging ${branch}`, { tracked: true });
  if (!stash) return merge();
  // Put back whatever happened (a merge that threw is undone already): → false when it clashed.
  const putBack = async (): Promise<boolean> => {
    const back = await stashApply(dir, stash.sha);
    if (back.ok) await stashDrop(dir, stash.sha);
    return back.ok;
  };
  let result: MergeResult;
  try {
    result = await merge();
  } catch (err) {
    if (!(await putBack())) throw new Error(`${err instanceof Error ? err.message : String(err)} Your own changes in the main folder are safe in the stash “${stash.message}”.`);
    throw err;
  }
  return (await putBack()) ? result : { ...result, stash: stash.message };
}
