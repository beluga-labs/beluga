/**
 * What of Beluga's notices reaches one phone, as it chose there (docs/companion.md, "Notifications"). Shared by the phone
 * app, which decides as a nudge comes, and the daemon, which decides for a browser before it sends one (daemon/web-push.ts).
 * Browser-safe, no imports.
 */

/** What you can turn off, each with its switch in Settings › Notifications. */
export type NoticeKey = 'needsYou' | 'done' | 'problems' | 'mentions' | 'pod';
export const NOTICE_KEYS: readonly NoticeKey[] = ['needsYou', 'done', 'problems', 'mentions', 'pod'];
export type NotifyPrefs = Readonly<Record<NoticeKey, boolean>> & {
  /** Do Not Disturb: until then, or (no time) until you turn it off. */
  readonly dnd?: { readonly until?: number } | null;
};

/** A nudge, as far as its switch goes (companion/push.ts). */
export interface Told {
  readonly kind: 'needsYou' | 'done' | 'mentions';
  /** `problem` or `pod`; a newer computer may say others. */
  readonly sort?: string | undefined;
}

/** What was saved, by any version: problems and whales came under Finished before they had a switch, so they start as it was. */
export function readPrefs(saved: Partial<NotifyPrefs> | undefined): NotifyPrefs {
  const done = saved?.done ?? true;
  return { needsYou: saved?.needsYou ?? true, done, problems: saved?.problems ?? done, mentions: saved?.mentions ?? true, pod: saved?.pod ?? done, dnd: saved?.dnd ?? null };
}

/** The switch a nudge has. */
export const keyOfNudge = (n: Told): NoticeKey => (n.kind !== 'done' ? n.kind : n.sort === 'problem' ? 'problems' : n.sort === 'pod' ? 'pod' : 'done');

export const quietNow = (p: Pick<NotifyPrefs, 'dnd'>, now: number): boolean => Boolean(p.dnd) && (p.dnd!.until === undefined || p.dnd!.until > now);

/** Does this nudge make a notification now? */
export const notifies = (p: NotifyPrefs, n: Told, now: number): boolean => p[keyOfNudge(n)] && !quietNow(p, now);
