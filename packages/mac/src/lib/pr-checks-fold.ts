/**
 * Whether a worktree's PR checks list (chat/PrStrip.tsx) was opened or closed by hand, kept per
 * worktree across visits and launches (in localStorage, for this computer). A choice holds while
 * the checks stay as they were when it was made: when they move on (running to failed, a new push
 * starting them again) the list goes back to opening by itself while they run or fail.
 */

const KEY = 'beluga.prChecksFold.v1';
/** More worktrees than anyone keeps open: what's saved stays small whatever is in it. */
const MAX = 300;

/** A choice: the list open or closed, made while the checks were in `checks`. */
export interface ChecksFold {
  readonly open: boolean;
  readonly checks: string;
}

export type ChecksFolds = Readonly<Record<string, ChecksFold>>;

const isFold = (v: unknown): v is ChecksFold =>
  typeof v === 'object' && v !== null && typeof (v as ChecksFold).open === 'boolean' && typeof (v as ChecksFold).checks === 'string';

/** The saved value read back (nothing, for anything that isn't a map of choices). */
export function readChecksFolds(raw: string | null | undefined): ChecksFolds {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const kept = Object.entries(value as Record<string, unknown>).filter((e): e is [string, ChecksFold] => e[0].length > 0 && isFold(e[1]));
    return Object.fromEntries(kept.slice(-MAX).map(([id, f]) => [id, { open: f.open, checks: f.checks }]));
  } catch {
    return {};
  }
}

/** Whether the list shows: the hand-made choice while the checks are as they were, else open while they run or fail. */
export function checksShown(fold: ChecksFold | undefined, checks: string): boolean {
  if (fold && fold.checks === checks) return fold.open;
  return checks === 'pending' || checks === 'failing';
}

/** The choices with this worktree's set (the newest last, the oldest dropped past the cap). */
export function withChecksFold(folds: ChecksFolds, workspaceId: string, fold: ChecksFold): ChecksFolds {
  const rest = Object.entries(folds).filter(([id]) => id !== workspaceId);
  return Object.fromEntries([...rest, [workspaceId, fold] as const].slice(-MAX));
}

let cache: ChecksFolds | undefined;

function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** The choices kept on this computer. */
export function loadChecksFolds(): ChecksFolds {
  if (!cache) {
    try {
      cache = readChecksFolds(storage()?.getItem(KEY));
    } catch {
      cache = {};
    }
  }
  return cache;
}

/** Keep this worktree's choice. */
export function saveChecksFold(workspaceId: string, fold: ChecksFold): void {
  cache = withChecksFold(loadChecksFolds(), workspaceId, fold);
  try {
    storage()?.setItem(KEY, JSON.stringify(cache));
  } catch {
    // No storage (or full): kept for this window.
  }
}

/** Forget what was loaded (tests). */
export function resetChecksFolds(): void {
  cache = undefined;
}
