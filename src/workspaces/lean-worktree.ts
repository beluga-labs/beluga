import { rm } from 'node:fs/promises';
import { git, gitInput, tryGit } from './git.js';

/**
 * A code-only worktree (BLG-1063): where no instant copy can be made (Windows on NTFS, another
 * drive), a heavy project's worktree leaves out the folders that hold most of its bytes (art,
 * audio, video, packed data), and Git LFS files stay small pointers, so it's made in seconds. The
 * agent works on the code; the engine can't open it.
 *
 * It's git's own skip-worktree marks in the worktree's own index: nothing in the repository's
 * config changes (a sparse checkout per worktree would turn on extensions.worktreeConfig, which
 * some git tools can't open), the main folder and other worktrees never see it, and git treats
 * what's left out as unchanged (`git add -A` doesn't delete it, a commit doesn't touch it).
 */

export interface FolderWeight {
  readonly path: string;
  readonly bytes: number;
  readonly files: number;
}

const MB = 1024 * 1024;
/** A folder heavy enough to leave out: this many bytes, in files this big on average (assets, not code). */
const HEAVY_BYTES = 100 * MB;
const HEAVY_AVERAGE = 256 * 1024;
/** A folder that's code: a few files at least, small ones. Its parent is never left out whole. */
const CODE_FILES = 5;
const CODE_AVERAGE = 64 * 1024;
/** Worth a code-only worktree when what's left out is at least this share of the project. */
export const LEAN_SHARE = 0.5;

interface Tally {
  bytes: number;
  files: number;
}

const add = (map: Map<string, Tally>, key: string, size: number): void => {
  const t = map.get(key) ?? { bytes: 0, files: 0 };
  t.bytes += size;
  t.files += 1;
  map.set(key, t);
};

const heavy = (t: Tally): boolean => t.bytes >= HEAVY_BYTES && t.bytes / t.files >= HEAVY_AVERAGE;
const codeLike = (t: Tally | undefined): boolean => Boolean(t && t.files >= CODE_FILES && t.bytes / t.files < CODE_AVERAGE);

/**
 * The folders a code-only worktree leaves out, from what git tracks (paths and sizes): a top folder
 * when it's heavy with nothing code-like in it, else its heavy subfolders (Assets/Art, not Assets,
 * when Assets/Scripts is code). Pure. Biggest first.
 */
export function heavyFolders(entries: ReadonlyArray<{ readonly path: string; readonly size: number }>): FolderWeight[] {
  const top = new Map<string, Tally>();
  const sub = new Map<string, Tally>();
  /** Files right in a top folder (not in a subfolder of it). */
  const direct = new Map<string, Tally>();
  for (const e of entries) {
    const parts = e.path.split('/');
    if (parts.length < 2) continue;
    add(top, parts[0]!, e.size);
    if (parts.length >= 3) add(sub, `${parts[0]}/${parts[1]}`, e.size);
    else add(direct, parts[0]!, e.size);
  }
  const out: FolderWeight[] = [];
  for (const [name, t] of top) {
    const children = [...sub].filter(([p]) => p.startsWith(`${name}/`));
    const hasCode = codeLike(direct.get(name)) || children.some(([, c]) => codeLike(c));
    if (heavy(t) && !hasCode) out.push({ path: name, ...t });
    else for (const [p, c] of children) if (heavy(c)) out.push({ path: p, ...c });
  }
  return out.sort((a, b) => b.bytes - a.bytes);
}

/** Files under `folders`, NUL-separated (for git's --stdin -z). */
async function filesUnder(dir: string, folders: readonly string[]): Promise<string> {
  return git(dir, ['ls-files', '-z', '--', ...folders.map((f) => `:(literal)${f}/`)], 10 * 60_000);
}

const LONG = 30 * 60_000;
/** LFS files stay pointers: their content isn't fetched or written (that's most of an asset folder's weight). */
const NO_SMUDGE = { GIT_LFS_SKIP_SMUDGE: '1' };

/**
 * Make the worktree at `dir` code-only: `add` follows `git worktree add --no-checkout`. On failure
 * it's taken away again (and `newBranch` deleted) and the error thrown, for the caller to make a full copy.
 */
export async function addLeanWorktree(o: { repo: string; dir: string; add: readonly string[]; newBranch?: string; leaveOut: readonly string[] }): Promise<void> {
  await git(o.repo, ['worktree', 'add', '--no-checkout', ...o.add]);
  try {
    await git(o.dir, ['read-tree', 'HEAD'], LONG);
    const skipped = await filesUnder(o.dir, o.leaveOut);
    if (skipped) await gitInput(o.dir, ['update-index', '-z', '--skip-worktree', '--stdin'], skipped, LONG);
    // Every file but the skipped ones (checkout-index passes over skip-worktree entries).
    await git(o.dir, ['checkout-index', '--all'], LONG, NO_SMUDGE);
  } catch (err) {
    await git(o.repo, ['worktree', 'remove', '--force', o.dir]).catch(() => undefined);
    await rm(o.dir, { recursive: true, force: true }).catch(() => undefined);
    await git(o.repo, ['worktree', 'prune']).catch(() => undefined);
    if (o.newBranch) await git(o.repo, ['branch', '-D', o.newBranch]).catch(() => undefined);
    throw err;
  }
}

/**
 * Bring a code-only worktree's left-out folders in (and its Git LFS files' content, when the
 * project uses LFS and git-lfs is there): a whole worktree from then on.
 */
export async function fillIn(dir: string, folders: readonly string[]): Promise<void> {
  const skipped = await filesUnder(dir, folders);
  if (skipped) {
    await gitInput(dir, ['update-index', '-z', '--no-skip-worktree', '--stdin'], skipped, LONG);
    await git(dir, ['checkout', '--', ...folders.map((f) => `:(literal)${f}/`)], LONG);
  }
  // LFS pointers written while it was code-only (in folders that stayed): their content now.
  if ((await tryGit(dir, ['lfs', 'version'])) !== undefined && (await tryGit(dir, ['lfs', 'ls-files', '--name-only']))?.trim()) {
    await git(dir, ['lfs', 'pull'], LONG);
  }
}
