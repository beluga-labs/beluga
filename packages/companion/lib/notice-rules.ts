import type { InboxNotice, MacFrame } from './link/protocol';

/**
 * The rules of the phone's notifications (docs/companion.md, "Notifications"): which switch a
 * nudge has, what's quiet now, whether one was already shown, and whether notifications can reach
 * this phone at all. Pure: lib/notifications.ts and the screens use it, tests/companion-notices.test.ts runs it.
 */

export type NudgeFrame = Extract<MacFrame, { t: 'nudge' }>;

/** What you can turn off, each with its switch in Settings › Notifications. */
export type NoticeKey = 'needsYou' | 'done' | 'problems' | 'mentions' | 'pod';
export type NotifyPrefs = Readonly<Record<NoticeKey, boolean>> & {
  /** Do Not Disturb: until then, or (no time) until you turn it off. */
  readonly dnd?: { readonly until?: number } | null;
};

/** What was saved, by any version: problems and whales came under Finished before they had a switch, so they start as it was. */
export function readPrefs(saved: Partial<NotifyPrefs> | undefined): NotifyPrefs {
  const done = saved?.done ?? true;
  return { needsYou: saved?.needsYou ?? true, done, problems: saved?.problems ?? done, mentions: saved?.mentions ?? true, pod: saved?.pod ?? done, dnd: saved?.dnd ?? null };
}

/** The switch a nudge has. */
export const keyOfNudge = (n: Pick<NudgeFrame, 'kind' | 'sort'>): NoticeKey => (n.kind !== 'done' ? n.kind : n.sort === 'problem' ? 'problems' : n.sort === 'pod' ? 'pod' : 'done');

/** The switch an inbox row has; none: this kind never notifies the phone. */
export function keyOfNotice(n: Pick<InboxNotice, 'kind' | 'tag'>): NoticeKey | undefined {
  if (n.kind === 'needsYou') return 'needsYou';
  if (n.tag === 'sentinel') return 'pod';
  return n.kind === 'done' || n.kind === 'problems' || n.kind === 'mentions' ? n.kind : undefined;
}

export const quietNow = (p: Pick<NotifyPrefs, 'dnd'>, now: number): boolean => Boolean(p.dnd) && (p.dnd!.until === undefined || p.dnd!.until > now);

/** Does this nudge make a notification now? */
export const notifies = (p: NotifyPrefs, n: Pick<NudgeFrame, 'kind' | 'sort'>, now: number): boolean => p[keyOfNudge(n)] && !quietNow(p, now);

/** Ids kept to tell a nudge that came again (its confirmation was lost with the link). */
const SEEN_KEPT = 200;
/** `fresh`: not shown before; and what to keep now. One without an id (an older computer's) is always fresh. */
export function markSeen(seen: readonly string[], id: string | undefined): { readonly fresh: boolean; readonly seen: readonly string[] } {
  if (id === undefined) return { fresh: true, seen };
  if (seen.includes(id)) return { fresh: false, seen };
  return { fresh: true, seen: [...seen, id].slice(-SEEN_KEPT) };
}

/** Can a notification reach this phone now, and what would fix it. */
export type Reach = 'yes' | 'reconnecting' | 'quiet' | 'blocked' | 'open-only' | 'battery';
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
