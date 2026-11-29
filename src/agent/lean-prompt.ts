/**
 * A code-only worktree's note for its agent (BLG-1063): which of the project's folders aren't in
 * it, that git treats them as unchanged, and where to read them when it must.
 */
export interface LeanPlace {
  /** Folders left out, from the project's top ("Assets/Art"). */
  readonly folders: readonly string[];
  /** The project's main folder, where they are. */
  readonly main: string;
}

export function buildLeanAppend(lean: LeanPlace): string {
  const list = lean.folders.map((f) => `${f}/`).join(', ');
  return (
    `\n\nThis worktree is code only: to make it in seconds, these folders of the project were left out (they hold its heavy assets): ${list}. ` +
    'Git treats them as unchanged, so they are not deleted, staged or committed by anything you do; leave them out (do not create, restore or check them out). ' +
    'Git LFS files elsewhere are small pointers, not their content. ' +
    `When you need to read something in them, read it from the main folder (${lean.main}), without changing anything there. ` +
    'The game engine or a full build cannot run here; when the work needs that, say so: the person can bring the folders in from the worktree’s Inspector.'
  );
}
