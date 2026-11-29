import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { cloneEntries, leaveOut } from './clone-tree.js';
import { fromGit, git, tryGit } from './git.js';
import { adoptIndex, statUnder } from './index-stat.js';
import { PROJECT_DIR } from '../shared/scratch-dir.js';

/**
 * A worktree made as an instant copy (BLG-1051): git sets up the worktree without writing a file,
 * the folder it copies (the main folder, or the worktree being forked) is cloned into it
 * copy-on-write, and that folder's index is taken over with each file's stat made the copy's own
 * (index-stat.ts), so git trusts every unchanged file instead of reading it again. Then it is
 * brought to its base: only files that differ there are written, and what was uncommitted in the
 * main folder is dropped (what git ignores, the caches, stays). A fork (`exact`) keeps it all.
 *
 * Never half made: anything that goes wrong before the worktree is whole takes it away again and
 * says why, so the caller makes a full copy instead.
 */

const LONG = 30 * 60_000;
/** Caches inside node_modules that name the folder they were made in (as setup-clone.ts drops). */
const NODE_CACHES = ['.cache', '.vite', '.vitest'];

export interface InstantOptions {
  /** The repository (its main folder). */
  readonly repo: string;
  /** The new worktree's folder. */
  readonly dir: string;
  /** What follows `git worktree add --no-checkout` (["-b", branch, dir, base], or [dir, branch]). */
  readonly add: readonly string[];
  /** The branch `add` makes, to delete again if the copy is given up. */
  readonly newBranch?: string;
  /** The folder copied. */
  readonly source: string;
  /** Keep the source as it is (a fork): its index, its uncommitted and untracked files. */
  readonly exact: boolean;
}

export type InstantResult = { readonly made: true; readonly files: number; readonly adopted: number } | { readonly made: false; readonly why: string };

const abs = (cwd: string, p: string): string => path.resolve(cwd, fromGit(p.trim()));

/** What of the source is copied: everything but git's own folder and Beluga's. */
const entriesOf = (source: string): string[] => readdirSync(source).filter((n) => n !== '.git' && n !== PROJECT_DIR);

/** node_modules folders at the top and one level down (a workspace's packages). */
function nodeModules(dir: string): string[] {
  const out: string[] = [];
  const list = (d: string): string[] => {
    try {
      return readdirSync(d, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules')
        .map((e) => e.name);
    } catch {
      return [];
    }
  };
  const at = (d: string): void => {
    if (existsSync(path.join(d, 'node_modules'))) out.push(path.join(d, 'node_modules'));
  };
  at(dir);
  for (const a of list(dir)) {
    at(path.join(dir, a));
    for (const b of list(path.join(dir, a))) at(path.join(dir, a, b));
  }
  return out;
}

/** Drop from the copy what mustn't come along (clone-tree.ts leaveOut) and caches that name the main folder. */
async function tidy(source: string, dir: string): Promise<void> {
  const gone = [...leaveOut(source).map((rel) => path.join(dir, ...rel.split('/'))), ...nodeModules(dir).flatMap((nm) => NODE_CACHES.map((c) => path.join(nm, c)))];
  await Promise.all(gone.map((p) => rm(p, { recursive: true, force: true }).catch(() => undefined)));
}

/** Take the source's index over for the copy; false when it had to be built again from HEAD. */
async function takeIndex(source: string, dir: string, index: Buffer, writtenNs: bigint, hashLen: 20 | 32): Promise<{ adopted: number; files: number } | undefined> {
  const target = abs(dir, await git(dir, ['rev-parse', '--git-path', 'index']));
  const result = await adoptIndex(index, { hashLen, writtenNs, stat: statUnder(dir), pause: () => new Promise((r) => setImmediate(r)) });
  if ('cant' in result) {
    await git(dir, ['read-tree', 'HEAD'], LONG);
    return undefined;
  }
  const tmp = `${target}.beluga-${process.pid}`;
  writeFileSync(tmp, result.index);
  renameSync(tmp, target);
  return { adopted: result.adopted, files: result.entries };
}

/** Make the worktree as an instant copy, or say why not (nothing left behind then). */
export async function addInstantWorktree(o: InstantOptions): Promise<InstantResult> {
  const sourceIndex = abs(o.source, await git(o.source, ['rev-parse', '--git-path', 'index']));
  if (!existsSync(sourceIndex)) return { made: false, why: 'the folder it copies has no index' };
  const hashLen = (await tryGit(o.source, ['rev-parse', '--show-object-format']))?.trim() === 'sha256' ? 32 : 20;
  // Read before the copy: a file changed after this is one git will look at again, as it should.
  const writtenNs = statSync(sourceIndex, { bigint: true }).mtimeNs;
  const index = readFileSync(sourceIndex);
  const entries = entriesOf(o.source);

  await git(o.repo, ['worktree', 'add', '--no-checkout', ...o.add]);
  const giveUp = async (why: string): Promise<InstantResult> => {
    await git(o.repo, ['worktree', 'remove', '--force', o.dir]).catch(() => undefined);
    await rm(o.dir, { recursive: true, force: true }).catch(() => undefined);
    await git(o.repo, ['worktree', 'prune']).catch(() => undefined);
    if (o.newBranch) await git(o.repo, ['branch', '-D', o.newBranch]).catch(() => undefined);
    return { made: false, why };
  };
  try {
    const cloned = await cloneEntries(o.source, o.dir, entries);
    if (!cloned.ok) return await giveUp(cloned.error ?? 'the copy failed');
    await tidy(o.source, o.dir);
    const taken = await takeIndex(o.source, o.dir, index, writtenNs, hashLen);
    if (!o.exact) {
      // To its base: only what differs is written; the main folder's uncommitted and untracked work goes.
      await git(o.dir, ['reset', '--hard', '--quiet'], LONG);
      await git(o.dir, ['clean', '-fd', '--quiet'], LONG);
    }
    return { made: true, files: taken?.files ?? 0, adopted: taken?.adopted ?? 0 };
  } catch (err) {
    return giveUp(err instanceof Error ? err.message : String(err));
  }
}
