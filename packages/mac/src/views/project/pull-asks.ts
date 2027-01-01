import type { GhPull } from '@beluga/core/issues/model.js';

/** What your agent can be asked as a pull request opens in a worktree. */
export type PullAsk = 'review' | 'fix_checks';

/** Failing checks can be fixed from here, unless it's from a fork (a push from here doesn't reach it). */
export const canFixChecks = (pull: Pick<GhPull, 'checks' | 'fork'>): boolean => pull.checks === 'failing' && !pull.fork;

/**
 * The message your agent gets. It names the pull request by its number only: its title and
 * description are someone else's words, which your agent reads as material, never as your ask.
 */
export function pullAskText(ask: PullAsk, pull: Pick<GhPull, 'number' | 'base'>): string {
  if (ask === 'fix_checks') return `The checks of pull request #${pull.number} fail. Its branch is checked out here. Read the failing logs, fix the cause, run what failed, then commit and push.`;
  return `Review pull request #${pull.number}. Its branch is checked out here${pull.base ? `; compare it with origin/${pull.base}` : ''}. Tell me what it changes, each problem you find with its file and line, the most serious first, and whether you would merge it. Don’t change any files, and don’t post anything on GitHub.`;
}
