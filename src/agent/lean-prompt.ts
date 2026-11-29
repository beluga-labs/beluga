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

/** A task's turn in the main folder (BLG-1068): the branch it works on there. */
export interface TurnPlace {
  readonly branch: string;
}

export function buildTurnAppend(turn: TurnPlace): string {
  return (
    `\n\nThis task works in the project's main folder while it's its turn, on its own branch ${turn.branch}; other tasks wait for the main folder. ` +
    `Stay on ${turn.branch}: don't switch branches, stash, reset or clean (Beluga puts your uncommitted work aside between turns and gives it back exactly). ` +
    `Commit your work on ${turn.branch}. Files the person keeps in the main folder that git ignores (dependencies, an engine's caches) are theirs: leave them as they are.`
  );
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
