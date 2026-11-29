/**
 * How a project's new worktrees are made (BLG-1051, BLG-1066): a full copy (git checks every file
 * out again), an instant copy (the main folder cloned copy-on-write, in seconds, sharing its space,
 * then made as clean as a full copy), an instant copy with caches (what git ignores comes along
 * too: an engine's imported assets, builds, data) or, where nothing can clone, code only (the
 * heavy asset folders left out, BLG-1063). Types and words only: browser-safe, the Mac shows them.
 */

/** How one worktree is made. */
export const COPY_KINDS = ['full', 'instant', 'cached', 'lean'] as const;
export type CopyKind = (typeof COPY_KINDS)[number];
/** What you chose for a project: Beluga decides, or always one way. */
export const COPY_MODES = ['auto', ...COPY_KINDS] as const;
export type CopyMode = (typeof COPY_MODES)[number];

export const COPY_MODE_LABEL: Readonly<Record<CopyMode, string>> = {
  auto: 'Automatic',
  full: 'Full copy',
  instant: 'Instant copy',
  cached: 'Instant copy with caches',
  lean: 'Code only',
};

/** Whether a worktree is (being) made as a clone of another checkout, sharing its space. */
export const isInstant = (kind: string | undefined): kind is 'instant' | 'cached' => kind === 'instant' || kind === 'cached';

/** What Beluga knows of a project's size and the disk it's on. */
export interface RepoWeight {
  /** Files git tracks, and their size as checked out (Git LFS files at their real size). */
  readonly trackedFiles: number;
  readonly trackedBytes: number;
  /** What else is in the main folder (caches, builds, data; not dependencies, which are reused on their own), once measured. */
  readonly ignoredBytes?: number;
  /** Space free where worktrees go. */
  readonly freeBytes: number;
  /** Whether worktrees can be cloned from the main folder here, and why not. */
  readonly canClone: boolean;
  readonly cantClone?: string;
  /** How long this project's last full copy took (learned when one was made). */
  readonly fullSeconds?: number;
  /** The folders a code-only worktree leaves out (most of the project's bytes, in big files), biggest first. */
  readonly heavy?: ReadonlyArray<{ readonly path: string; readonly bytes: number; readonly files: number }>;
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
  /** Whether a code-only worktree is worth it (heavy folders hold most of the project), and what it leaves out. */
  readonly leanPossible: boolean;
  readonly leanFolders: readonly string[];
  /** One sentence: what happens and why ("14 GB in 210,000 files: a full copy takes about 4 min…"). */
  readonly why: string;
  /**
   * On Windows 11, when the project's drive can't make instant copies and its worktrees cost
   * something you'd notice: a Dev Drive would make them instant (BLG-1062).
   */
  readonly devDriveHelps?: boolean;
  /** About how long a full copy takes, and the space it takes. */
  readonly fullSeconds: number;
  readonly fullBytes: number;
  /** A full copy fits in the space that's free. */
  readonly fullFits: boolean;
  readonly weight?: RepoWeight;
}

/** A per-task override: what this one worktree is made as (unset: the project's choice). */
export const copyKindLabel = (kind: CopyKind): string => COPY_MODE_LABEL[kind];
