import { formatBytes } from './format.js';
import type { CopyChoice, CopyMode, CopySource, RepoWeight } from './worktree-copy.js';

/**
 * Which way a project's new worktrees are made (BLG-1051), and the sentence that says why. Pure.
 *
 * Automatic makes an instant copy when the full one would cost you something you'd notice, whatever
 * the project is (a game, an engine of your own, a dataset, a monorepo): it would take about a
 * minute or more, eat into the space that's left, or leave behind a lot that git ignores (caches,
 * builds, downloaded data) to be made again. Anything smaller gets a full copy, as always: nothing
 * of the main folder's own state comes along where there's nothing to gain.
 */

const GB = 1024 ** 3;
/** A full copy this slow is worth avoiding. */
export const SLOW_SECONDS = 60;
/** What git ignores in the main folder that's worth carrying instead of making again. */
export const IGNORED_WORTH = 5 * GB;
/** A full copy that takes this share of the free space, or leaves less than this free, is too much. */
export const SPACE_SHARE = 0.1;
export const SPACE_LEFT = 20 * GB;
/** Below this a full copy never counts as eating into the space (whatever is left). */
const SPACE_MIN = 512 * 1024 ** 2;
/** Kept free after a full copy, or it's refused before it starts. */
export const SPACE_MARGIN = 2 * GB;
/** How fast a checkout writes, as measured on a Mac (35 s for 60,000 files and 1.5 GB). */
const BYTES_PER_SECOND = 80 * 1024 ** 2;
const FILES_PER_SECOND = 4000;

/** About how long a full copy takes: what this project's last one took, else worked out from its size. */
export function fullSeconds(w: Pick<RepoWeight, 'trackedBytes' | 'trackedFiles' | 'fullSeconds'>): number {
  return w.fullSeconds ?? Math.ceil(w.trackedBytes / BYTES_PER_SECOND + w.trackedFiles / FILES_PER_SECOND);
}

/** "about 4 min", "about 40 s", "a few seconds" */
export function duration(seconds: number): string {
  if (seconds < 10) return 'a few seconds';
  if (seconds < 90) return `about ${Math.round(seconds / 10) * 10} s`;
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} min`;
  return `about ${(seconds / 3600).toFixed(1).replace(/\.0$/, '')} h`;
}

const count = (n: number): string => n.toLocaleString('en-US');

/** Why a full copy costs too much here; empty when it doesn't. */
export function reasons(w: RepoWeight): string[] {
  const out: string[] = [];
  const secs = fullSeconds(w);
  if (secs >= SLOW_SECONDS) out.push(`a full copy takes ${duration(secs)}`);
  const share = w.freeBytes > 0 ? w.trackedBytes / w.freeBytes : 1;
  if (w.trackedBytes >= SPACE_MIN && (share >= SPACE_SHARE || w.freeBytes - w.trackedBytes < SPACE_LEFT)) out.push(`it would use ${formatBytes(w.trackedBytes)} of the ${formatBytes(w.freeBytes)} free`);
  if ((w.ignoredBytes ?? 0) >= IGNORED_WORTH) out.push(`${formatBytes(w.ignoredBytes!)} that git ignores (caches, builds, data) would have to be made again`);
  return out;
}

const joined = (parts: readonly string[]): string => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

const SHARES = 'An instant copy takes seconds, brings the caches along and shares its space with the main folder.';

/** What a project's new worktrees are, from what you chose and what's known of it (`weight`: unknown yet). */
export function pickCopy(mode: CopyMode, source: CopySource, weight: RepoWeight | undefined): CopyChoice {
  const instantPossible = weight?.canClone ?? false;
  const secs = weight ? fullSeconds(weight) : 0;
  const bytes = weight?.trackedBytes ?? 0;
  const fullFits = !weight || weight.trackedBytes + SPACE_MARGIN <= weight.freeBytes;
  const base = { mode, source, instantPossible, fullSeconds: secs, fullBytes: bytes, fullFits, ...(weight ? { weight } : {}) };
  const size = weight ? `${formatBytes(weight.trackedBytes)} in ${count(weight.trackedFiles)} files` : '';
  const cant = weight?.cantClone ?? 'this disk can’t make instant copies';

  if (mode === 'full') return { ...base, use: 'full', why: weight ? `Each worktree is a fresh checkout of ${size}, ${duration(secs)} each.` : 'Each worktree is a fresh checkout.' };
  if (mode === 'instant') {
    if (instantPossible) return { ...base, use: 'instant', why: `Each worktree is cloned from the main folder. ${SHARES}` };
    return { ...base, use: 'full', why: `Full copies for now: ${cant}.` };
  }
  if (!weight) return { ...base, use: 'full', why: 'Measuring this project. Until then each worktree is a fresh checkout.' };
  const why = reasons(weight);
  if (!why.length) return { ...base, use: 'full', why: `Full copy: ${size} is quick to check out (${duration(secs)}).` };
  const reason = joined(why);
  if (!instantPossible) return { ...base, use: 'full', why: `Full copy, although ${reason}: ${cant}.` };
  return { ...base, use: 'instant', why: `Instant copy: this project is ${size}, ${reason}. ${SHARES}` };
}
