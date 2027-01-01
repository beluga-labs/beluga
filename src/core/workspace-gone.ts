import type { DomainState } from './store.js';

/** Where a conversation's worktree stands: here, put in the archive, or not known (deleted, or a friend's you left). */
export function workspaceOf(state: Pick<DomainState, 'projects' | 'shared'>, id: string): 'here' | 'archived' | 'gone' {
  for (const p of state.projects) {
    const ws = p.workspaces.find((w) => w.id === id);
    if (ws) return ws.archived ? 'archived' : 'here';
  }
  return state.shared.some((w) => w.id === id) ? 'here' : 'gone';
}
