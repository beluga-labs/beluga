import type { NoticeKey } from '../../../src/shared/notice-prefs';
import type { InboxNotice, MacFrame } from './link/protocol';

export { keyOfNudge, type NoticeKey, notifies, type NotifyPrefs, quietNow, readPrefs } from '../../../src/shared/notice-prefs';

/**
 * The rules of the phone's notifications (docs/companion.md, "Notifications"): which switch a
 * nudge has, what's quiet now, whether one was already shown, and whether notifications can reach
 * this phone at all. Pure: lib/notifications.ts and the screens use it, tests/companion-notices.test.ts runs it.
 */

export type NudgeFrame = Extract<MacFrame, { t: 'nudge' }>;

/** The switch an inbox row has; none: this kind never notifies the phone. */
export function keyOfNotice(n: Pick<InboxNotice, 'kind' | 'tag'>): NoticeKey | undefined {
  if (n.kind === 'needsYou') return 'needsYou';
  if (n.tag === 'sentinel') return 'pod';
  return n.kind === 'done' || n.kind === 'problems' || n.kind === 'mentions' ? n.kind : undefined;
}

/** Ids kept to tell a nudge that came again (its confirmation was lost with the link). */
const SEEN_KEPT = 200;
/** `fresh`: not shown before; and what to keep now. One without an id (an older computer's) is always fresh. */
export function markSeen(seen: readonly string[], id: string | undefined): { readonly fresh: boolean; readonly seen: readonly string[] } {
  if (id === undefined) return { fresh: true, seen };
  if (seen.includes(id)) return { fresh: false, seen };
  return { fresh: true, seen: [...seen, id].slice(-SEEN_KEPT) };
}

/** Can a notification reach this phone now, and what would fix it. */
export type Reach = 'yes' | 'reconnecting' | 'quiet' | 'blocked' | 'open-only' | 'battery' | 'browser-off' | 'browser-blocked' | 'browser-install';
/** The same for a browser, from what it says of itself (shared/web-app.ts). */
export const reachInBrowser = (push: string, quiet: boolean): Reach => (push === 'on' ? (quiet ? 'quiet' : 'yes') : push === 'off' ? 'browser-off' : push === 'blocked' ? 'browser-blocked' : push === 'needs-install' ? 'browser-install' : 'open-only');
export function reachNow(s: { readonly permission: string; /** Stay connected exists here (Android). */ readonly canStay: boolean; readonly stay: boolean; readonly unrestricted: boolean; readonly linked: boolean; readonly quiet: boolean }): Reach {
  if (s.permission === 'denied') return 'blocked';
  if (!s.canStay || !s.stay) return 'open-only';
  if (s.quiet) return 'quiet';
  if (!s.unrestricted) return 'battery';
  return s.linked ? 'yes' : 'reconnecting';
}

/** The inbox split at local midnight, newest first. */
export function byDay<N extends { readonly at: number }>(notices: readonly N[], now: number): { readonly today: readonly N[]; readonly earlier: readonly N[] } {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const sorted = [...notices].sort((a, b) => b.at - a.at);
  return { today: sorted.filter((n) => n.at >= midnight), earlier: sorted.filter((n) => n.at < midnight) };
}
