/**
 * When Beluga may put a worktree away by itself (BLG-1708): the one rule for whoever decides it.
 * Nothing works in it or waits there, nobody asked to keep it, its pull request isn't open, it had no
 * activity for the days asked, and git says that nothing in it would be lost. Pure and browser-safe.
 */

const DAY_MS = 86_400_000;

/** What putting a worktree away for good would lose (undefined: couldn't tell, so it stays). */
export interface GitReading {
  /** Changes not committed. */
  readonly uncommitted: boolean;
  /** Commits that are neither pushed nor merged. */
  readonly unpushed: boolean;
}

export const UNREADABLE = 'Beluga couldn’t read its git state';
export const NOT_COMMITTED = 'it has changes not committed';
export const NOT_PUSHED = 'it has commits not pushed';

/** Why it stays, from git; undefined: nothing would be lost. */
export function gitKeeps(git: GitReading | undefined): string | undefined {
  if (!git) return UNREADABLE;
  if (git.uncommitted) return NOT_COMMITTED;
  if (git.unpushed) return NOT_PUSHED;
  return undefined;
}

export interface PutAwayFacts {
  /** The last activity in it, its chat's included (epoch ms). */
  readonly lastAt: number;
  /** An agent, a thread or a question of it, or of the chat it works for, is at work or waits. */
  readonly busy: boolean;
  /** Its pull request is open. */
  readonly prOpen?: boolean;
  /** Someone asked to keep it. */
  readonly keepAsked?: boolean;
  /** Another tool made it: not Beluga's to put away. */
  readonly outside?: boolean;
}

/** Whether it is old and quiet enough that git decides. Git is only worth reading then. */
export const isDue = (f: PutAwayFacts, now: number, afterDays: number): boolean => !f.busy && !f.prOpen && !f.keepAsked && !f.outside && now - f.lastAt >= afterDays * DAY_MS;
