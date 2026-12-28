import type { Project, Workspace } from './types.js';

/**
 * Which project's list a chat is in, on every screen. It is worked out from its worktrees and never
 * saved: the chat's own project keeps its settings, folder and permissions. Pure and browser-safe
 * (tests/mac-nesting.test.ts).
 */

/** The project a chat moved to: all its worktrees are in that one, and it was started in another. None when it works in its own too, in several others, or in none; and for a chat of no project. */
export function movedProjectOf(projects: readonly Project[], ws: Workspace): string | undefined {
  if (ws.kind !== 'chat' || ws.archived || !ws.worktrees?.length || !projects.find((p) => p.id === ws.projectId)?.root) return undefined;
  const ids = new Set(ws.worktrees);
  const works = projects.filter((p) => p.workspaces.some((w) => ids.has(w.id) && w.chat === ws.id && !w.archived));
  return works.length === 1 && works[0]!.id !== ws.projectId ? works[0]!.id : undefined;
}

/** The project whose list a chat or worktree is in: the one a chat moved to, else its own. */
export const listedProjectOf = (projects: readonly Project[], ws: Workspace): string => movedProjectOf(projects, ws) ?? ws.projectId;
