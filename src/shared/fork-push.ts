/** How a fork's pull request checked out here can be pushed to (BLG-1989). */
export interface ForkPush {
  /** Whose fork; unset: GitHub didn't say. */
  readonly owner?: string;
  /** The shell command that pushes HEAD to its branch on the fork. Unset: this can't be pushed to. */
  readonly command?: string;
}

export const forkName = (fork: ForkPush): string => (fork.owner ? `${fork.owner}'s fork` : "someone else's fork");

/** Why a fork's pull request can't be pushed to, as the end of a sentence. */
export const forkRefusal = (fork: ForkPush): string => (fork.owner ? `${fork.owner}'s fork doesn't let maintainers push to this pull request` : "GitHub didn't say that its fork lets maintainers push to it");
