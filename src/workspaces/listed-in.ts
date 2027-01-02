import type { Project, Workspace } from './types.js';

/**
 * Which project's list a chat is in, on every screen. It is worked out from its worktrees and never
 * saved: the chat's own project keeps its settings, folder and permissions. Pure and browser-safe
 * (tests/mac-nesting.test.ts).
 */

/** The projects a chat's live worktrees are in, in the projects' order. */
function worksIn(projects: readonly Project[], ws: Workspace): readonly Project[] {
  if (ws.kind !== 'chat' || ws.archived || !ws.worktrees?.length) return [];
  const ids = new Set(ws.worktrees);
  return projects.filter((p) => p.workspaces.some((w) => ids.has(w.id) && w.chat === ws.id && !w.archived));
}

/** The one project all of them are in. None when it works in several, or in none. */
function worksOnlyIn(projects: readonly Project[], ws: Workspace): string | undefined {
  const works = worksIn(projects, ws);
  return works.length === 1 ? works[0]!.id : undefined;
}

/** The project a chat moved to: all its worktrees are in that one, and it was started in another. None when it works in its own too, in several others, or in none; and for a chat of no project. */
export function movedProjectOf(projects: readonly Project[], ws: Workspace): string | undefined {
  if (ws.kind !== 'chat' || !projects.find((p) => p.id === ws.projectId)?.root) return undefined;
  const only = worksOnlyIn(projects, ws);
  return only !== ws.projectId ? only : undefined;
}

/** The project whose list a chat or worktree is in: the one a chat moved to, else its own. */
export const listedProjectOf = (projects: readonly Project[], ws: Workspace): string => movedProjectOf(projects, ws) ?? ws.projectId;

export interface OtherProject {
  readonly id: string;
  readonly name: string;
}

/**
 * The projects something a chat started works in, when they aren't just the chat's own: a thread like
 * that has a row of its own, not one under the chat (core/threads/holder.ts). In one project: in that
 * project's list. In several: in Chats, with their icons, as any chat that works in several. Empty:
 * the same project as the chat, or none. `parent`: the chat's channel.
 */
export function otherProjectsOf(projects: readonly Project[], ws: Workspace, parent: string): readonly OtherProject[] {
  const said = (list: readonly Project[]): OtherProject[] => list.filter((p) => p.root).map((p) => ({ id: p.id, name: p.name }));
  const several = worksIn(projects, ws);
  if (several.length > 1) return said(several);
  const homeOf = (w: Workspace): string => worksOnlyIn(projects, w) ?? w.projectId;
  const id = homeOf(ws);
  const chat = projects.flatMap((p) => p.workspaces).find((w) => `ws:${w.id}` === parent);
  return chat && homeOf(chat) === id ? [] : said(projects.filter((p) => p.id === id));
}
