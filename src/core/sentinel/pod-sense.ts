import { type LooseEnd, alike, byPress, isShown } from './ends.js';
import type { Offer, OffersLook } from './offers.js';

/**
 * What the pod makes of it together (docs/sentinel-bots.md, The pod thinks together): one budget for
 * what may interrupt you, which findings belong together, and what to say when you come back. Plain
 * rules; the lead (pod-agent.ts) only adds what takes reading. Pure and browser-safe.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** What all whales together may interrupt you with by themselves in a day, and the least time between two. */
export const BUDGET = { perDay: 5, gap: 45 * 60_000, urgentPerDay: 3 } as const;

/** What interrupted you lately. */
export interface Spent {
  readonly at: number;
  readonly urgent?: boolean;
}
export const lately = (spent: readonly Spent[], now: number): Spent[] => spent.filter((x) => now - x.at < DAY && x.at <= now);
/** Whether one more may interrupt now. What is urgent has a few of its own, so a chatty morning never hides a fire. */
export function mayInterrupt(spent: readonly Spent[], now: number, urgent = false): boolean {
  const day = lately(spent, now);
  if (urgent && day.filter((x) => x.urgent).length < BUDGET.urgentPerDay) return true;
  const usual = day.filter((x) => !x.urgent);
  return usual.length < BUDGET.perDay && !usual.some((x) => now - x.at < BUDGET.gap);
}

/** Findings with one cause, as the lead or a whale said, or as their words say. */
export interface Joined {
  readonly ids: readonly string[];
  /** What they have in common, in a line. */
  readonly say?: string;
}
/** Of two whales, about one project, and this much alike: one thing seen twice. */
const ALIKE = 0.4;

const linked = (a: LooseEnd, b: LooseEnd, said: readonly Joined[]): boolean =>
  Boolean(a.related?.includes(b.id) || b.related?.includes(a.id)) || said.some((j) => j.ids.includes(a.id) && j.ids.includes(b.id)) || (a.sentinelId !== b.sentinelId && a.project !== undefined && a.project === b.project && alike(a.title, b.title) >= ALIKE);

/** The open ones, the most pressing first, those that belong together as one. */
export function groupsOf(all: readonly LooseEnd[] | undefined, said: readonly Joined[], now: number): ReadonlyArray<{ readonly ends: readonly LooseEnd[]; readonly say?: string }> {
  let left = (all ?? []).filter((e) => isShown(e, now)).sort(byPress);
  const out: Array<{ ends: LooseEnd[]; say?: string }> = [];
  while (left.length) {
    const group = [left[0]!];
    left = left.slice(1);
    for (let i = 0; i < group.length; i++) {
      const more = left.filter((e) => linked(group[i]!, e, said));
      group.push(...more);
      left = left.filter((e) => !more.includes(e));
    }
    const say = group.length > 1 ? said.find((j) => group.filter((e) => j.ids.includes(e.id)).length > 1)?.say : undefined;
    out.push({ ends: group.sort(byPress), ...(say ? { say } : {}) });
  }
  return out;
}

/** Whales whose findings belong together: they swim side by side. */
export const togetherOf = (all: readonly LooseEnd[] | undefined, said: readonly Joined[], now: number): string[][] =>
  groupsOf(all, said, now)
    .map((g) => [...new Set(g.ends.map((e) => e.sentinelId))])
    .filter((ids) => ids.length > 1);

export interface Back {
  readonly handled: readonly LooseEnd[];
  readonly found: readonly LooseEnd[];
  readonly waits: readonly LooseEnd[];
}
/** Away this long: there is something to say when you come back. */
export const AWAY_MS = 3 * HOUR;
/** Since you last looked: what they settled themselves, what is new, and what waits for you. */
export function sinceYou(all: readonly LooseEnd[] | undefined, since: number, now: number): Back {
  const ends = all ?? [];
  return {
    handled: ends.filter((e) => e.outcome === 'fixed' && (e.closedAt ?? 0) > since),
    found: ends.filter((e) => isShown(e, now) && e.at > since),
    waits: ends.filter((e) => isShown(e, now) && e.state === 'waiting').sort(byPress),
  };
}

/** What the pod knows together, as the screens have it. */
export interface PodView {
  readonly ends: readonly LooseEnd[];
  readonly joined: readonly Joined[];
  /** The sorts of fix each may do without asking, by whale. */
  readonly alone: Readonly<Record<string, readonly string[]>>;
  readonly offers: readonly Offer[];
  /** When your agent looked for offers, and over how much. */
  readonly look?: OffersLook;
  /** Never had a whale, and there is something to show: one may come by, once ever. */
  readonly invite?: true;
}
