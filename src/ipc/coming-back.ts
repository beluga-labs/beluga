import type { Method } from './api.js';
import { toastsFailure } from './client.js';

/**
 * What a browser's page does with what you ask while its link is down (docs/web.md, "Coming back"). Browser-safe.
 */

/** How a page whose link drops comes back: where its page id is from, where to try, and when to try at once. */
export interface ComeBack {
  /** This page's own secret id (32 hex), made once as it loads. */
  readonly screen: string;
  /** Before another try that isn't the first: where the daemon is now. Rejects when it can't be asked (the page tries later). */
  readonly again: () => Promise<string>;
  /** Hears when it's worth trying now (online again, looked at again, the phone app's link is up) → how to stop. */
  readonly onWake?: (wake: () => void) => () => void;
  /** Nobody looks at the page: no need to check that the link still answers. */
  readonly idle?: () => boolean;
}

export type LinkState = { readonly state: 'on' } | { readonly state: 'away'; readonly since: number; readonly asOf: number; /** A try is going on, and the device says it's online. */ readonly trying: boolean };

/** One thing you sent that hasn't gone, or may not have. */
export interface WaitingCall {
  readonly id: number;
  readonly method: Method;
  readonly args: readonly unknown[];
  readonly at: number;
}

/** Words of yours: they wait as long as it takes, and go once. */
const SENDS: ReadonlySet<Method> = new Set<Method>(['session.submit', 'workspaces.startChat', 'workspaces.startWorktree', 'network.dm.send', 'network.groups.send', 'network.post']);
export const isSend = (method: Method): boolean => SENDS.has(method);

/** A name that only reads (`list`, `readRange`, `setupLog`): asked again while it waits, it's the same question, and it may run twice. */
const READS = /\.(?:list|get|read|status|info|search|find|load|diff|tree|steps|scratch|version|history|activity|outputs?|excerpt|languages|ways|log)(?:[A-Z]\w*)?$|\.\w+(?:List|Status|Info|Search|Log|History|Activity|Version|Steps|Diff)$/;
export const isRead = (method: Method): boolean => READS.test(method);

/** Anything else you pressed (Merge, Archive…) isn't done much later, behind your back. */
export const ACT_WAITS_MS = 3 * 60_000;
/** More than this waiting: the page asks by itself, and the rest is refused. */
export const MAX_WAITING = 200;

export class AwayError extends Error {
  override name = 'AwayError';
}

/** What to do with a call made while the link is down. */
export function whenAway(method: Method, quiet: boolean, waiting: number): 'refuse' | 'wait' {
  if (isSend(method)) return 'wait';
  return quiet || !toastsFailure(method) || waiting >= MAX_WAITING ? 'refuse' : 'wait';
}

/** Whether a call that waited this long is still wanted. */
export const stillWanted = (method: Method, waitedMs: number): boolean => isSend(method) || isRead(method) || waitedMs <= ACT_WAITS_MS;

export const AWAY_WORDS = 'Your computer can’t be reached now.';
export const TOO_LATE_WORDS = 'Not done: your computer couldn’t be reached for a while. Try again.';
export const LATE_UNSURE_WORDS = 'The link was gone too long to know whether this went through. Check, then try again.';
export const UNSURE_WORDS = 'Beluga restarted before it answered. Check whether it went through.';

/** How long to wait before try `n` (0: at once). */
export const waitBefore = (n: number): number => (n === 0 ? 0 : Math.min(10_000, 500 * 2 ** (n - 1)));
