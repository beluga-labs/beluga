/**
 * How a project's new worktrees are made (BLG-1051): a full copy (git checks every file out again)
 * or an instant copy (the main folder cloned copy-on-write, in seconds, sharing its space, with
 * what git ignores carried along). Types and words only: browser-safe, the Mac shows them.
 */

/** What you chose for a project: Beluga decides, or always one way. */
export const COPY_MODES = ['auto', 'full', 'instant'] as const;
export type CopyMode = (typeof COPY_MODES)[number];
/** How one worktree is made. */
export type CopyKind = 'full' | 'instant';

export const COPY_MODE_LABEL: Readonly<Record<CopyMode, string>> = {
  auto: 'Automatic',
  full: 'Full copy',
  instant: 'Instant copy',
};

/** What Beluga knows of a project's size and the disk it's on. */
export interface RepoWeight {
  /** Files git tracks, and their size as checked out (Git LFS files at their real size). */
  readonly trackedFiles: number;
  readonly trackedBytes: number;
  /** What else is in the main folder (caches, dependencies, builds, data), once measured. */
  readonly ignoredBytes?: number;
  /** Space free where worktrees go. */
  readonly freeBytes: number;
  /** Whether worktrees can be cloned from the main folder here, and why not. */
  readonly canClone: boolean;
  readonly cantClone?: string;
  /** How long this project's last full copy took (learned when one was made). */
  readonly fullSeconds?: number;
}

/** Where the choice for a project comes from. */
export type CopySource = 'default' | 'yours' | 'beluga.json' | 'klaud.json';

/** What a project's new worktrees will be, and why, in words for its settings and the new-worktree box. */
export interface CopyChoice {
  readonly mode: CopyMode;
  readonly source: CopySource;
  /** What a new worktree gets now. */
  readonly use: CopyKind;
  /** Whether an instant copy can be made here at all. */
  readonly instantPossible: boolean;
  /** One sentence: what happens and why ("14 GB in 210,000 files: a full copy takes about 4 min…"). */
  readonly why: string;
  /** About how long a full copy takes, and the space it takes. */
  readonly fullSeconds: number;
  readonly fullBytes: number;
  /** A full copy fits in the space that's free. */
  readonly fullFits: boolean;
  readonly weight?: RepoWeight;
}

/** A per-task override: what this one worktree is made as (unset: the project's choice). */
export const copyKindLabel = (kind: CopyKind): string => (kind === 'instant' ? 'Instant copy' : 'Full copy');
