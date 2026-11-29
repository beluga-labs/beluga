import type { Store } from './store.js';

/**
 * A new chat's or worktree's page starts in Settings' mode (Start new work in): a pick there is for
 * that one alone, so the page goes back to it once the new one is made, or when the setting changes.
 * Plan First is the 'draft' channel's plan mode; Advanced Planning is the Mac's to arm (where it
 * can't be, the page plans first).
 */
export function resetDraftMode(store: Store): void {
  const state = store.getState();
  const on = state.prefs.startMode !== 'act';
  if ((state.planMode.draft === true) !== on) store.dispatch({ type: 'plan_mode', channel: 'draft', on });
}
