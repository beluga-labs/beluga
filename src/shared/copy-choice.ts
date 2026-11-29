import { formatBytes } from './format.js';
import type { CopyChoice, CopyMode, CopySource, RepoWeight } from './worktree-copy.js';

/**
 * Which way a project's new worktrees are made (BLG-1051, BLG-1066), and the sentence that says
 * why. Pure.
 *
 * Automatic makes an instant copy when a full one would cost something you'd notice, whatever the
 * project is (a game, an engine of your own, a dataset, a monorepo): it would take 15 s or more,
 * take a gigabyte or more of space, or eat into the space that's left. An instant copy starts as
 * clean as a full one, so that's all it takes. It brings the caches too (an instant copy with
 * caches) only when the main folder holds 5 GB or more that git ignores besides dependencies
 * (an engine's imported assets, builds, data), which would take long to make again. Anything
 * smaller gets a full copy, as always.
 */

const GB = 1024 ** 3;
/** A full copy you'd notice: this slow, or this big. */
export const NOTICEABLE_SECONDS = 15;
export const NOTICEABLE_BYTES = GB;
/** What git ignores in the main folder (besides dependencies) that's worth carrying instead of making again. */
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

/** What a full copy would cost here that you'd notice; empty when nothing. */
export function costs(w: RepoWeight): string[] {
  const out: string[] = [];
  const secs = fullSeconds(w);
  if (secs >= NOTICEABLE_SECONDS) out.push(`a full copy takes ${duration(secs)}`);
  const share = w.freeBytes > 0 ? w.trackedBytes / w.freeBytes : 1;
  if (w.trackedBytes >= SPACE_MIN && (share >= SPACE_SHARE || w.freeBytes - w.trackedBytes < SPACE_LEFT)) out.push(`it would use ${formatBytes(w.trackedBytes)} of the ${formatBytes(w.freeBytes)} free`);
  else if (w.trackedBytes >= NOTICEABLE_BYTES) out.push(`each full copy takes ${formatBytes(w.trackedBytes)} of space`);
  return out;
}

/** The caches worth bringing along, in words; undefined when there aren't enough to matter. */
export function cachesWorth(w: RepoWeight): string | undefined {
  return (w.ignoredBytes ?? 0) >= IGNORED_WORTH ? `${formatBytes(w.ignoredBytes!)} of caches, builds and data that git ignores would have to be made again` : undefined;
}

const joined = (parts: readonly string[]): string => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

const CLEAN = 'An instant copy takes seconds, shares its space with the main folder and starts as clean as a full copy.';
const CACHED = 'It takes seconds, shares its space with the main folder and brings what git ignores along, so nothing is made again.';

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
  if (mode === 'instant' || mode === 'cached') {
    if (!instantPossible) return { ...base, use: 'full', why: `Full copies for now: ${cant}.` };
    return { ...base, use: mode, why: mode === 'instant' ? `Each worktree is cloned from the main folder. ${CLEAN}` : `Each worktree is cloned from the main folder with everything in it. ${CACHED}` };
  }
  if (!weight) return { ...base, use: 'full', why: 'Measuring this project. Until then each worktree is a fresh checkout.' };
  const cost = costs(weight);
  const caches = cachesWorth(weight);
  if (!cost.length && !caches) return { ...base, use: 'full', why: `Full copy: ${size} is quick to check out (${duration(secs)}).` };
  const reason = joined([...cost, ...(caches ? [caches] : [])]);
  if (!instantPossible) return { ...base, use: 'full', why: `Full copy, although ${reason}: ${cant}.` };
  if (caches) return { ...base, use: 'cached', why: `Instant copy with caches: this project is ${size}, ${reason}. ${CACHED}` };
  return { ...base, use: 'instant', why: `Instant copy: this project is ${size}, ${reason}. ${CLEAN}` };
}
