import path from 'node:path';
import { inUse } from '../workspaces/leftovers.js';
import { removeWorktreeKeepingBranch } from '../workspaces/others.js';
import type { Workspace } from '../workspaces/types.js';

/**
 * The worktrees an agent made by hand (`git worktree add`) in a chat's own folder go with the chat,
 * by the rule of its sub-agents' worktrees (agent-worktree-cleanup.ts): the branch always stays, and
 * one with uncommitted changes, with something at work in it, or with no branch is kept.
 */

export interface ChatCleanup {
  readonly removed: number;
  /** The names of those kept. */
  readonly kept: readonly string[];
}

/** `busy`: an agent works in it now. `lane`: runs the git step in the repository's turn. */
export async function removeChatWorktrees(list: readonly Workspace[], busy: (w: Workspace) => boolean, lane: <T>(repo: string, job: () => Promise<T>) => Promise<T>): Promise<ChatCleanup> {
  const kept: Workspace[] = [];
  let removed = 0;
  // Inner ones first: removing the outer folder would take one that is kept along.
  for (const w of [...list].sort((a, b) => b.path.length - a.path.length)) {
    const holdsKept = kept.some((k) => k.path.startsWith(w.path + path.sep));
    if (holdsKept || !w.branch || busy(w) || (await inUse(w.path)) || !(await lane(w.projectRoot, () => gone(w)))) kept.push(w);
    else removed++;
  }
  return { removed, kept: kept.map((w) => w.name) };
}

/** What to tell you afterwards (nothing when there were none). */
export function chatCleanupText(c: ChatCleanup): string | undefined {
  const n = (k: number): string => `${k} worktree${k === 1 ? '' : 's'}`;
  const removed = c.removed ? `Removed ${n(c.removed)} from its folder (branches kept).` : '';
  const kept = c.kept.length ? `Kept ${n(c.kept.length)} in its folder (${c.kept.join(', ')}): uncommitted changes, something at work there, or no branch.` : '';
  return [removed, kept].filter(Boolean).join(' ') || undefined;
}

const gone = (w: Workspace): Promise<boolean> =>
  removeWorktreeKeepingBranch(w.projectRoot, w.path, false).then(
    () => true,
    () => false,
  );
