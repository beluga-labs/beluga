import { z } from 'zod';

/**
 * Whales the pod page offers (docs/sentinel-bots.md, Offers): a few, each because of something you
 * really do. They wait on the page and are never notified. Plain code counts what Beluga has on this
 * computer; now and then, when your week has clear room left, your own agent reads that same digest
 * once and words better ones (offers-look.ts). This file is the rules. Pure and browser-safe.
 */

const DAY = 86_400_000;
export const OFFERS_MOST = 3;
/** Turned down this often, a kind isn't offered again. */
export const KIND_NO = 2;

export const OfferSchema = z.object({
  id: z.string().min(1).max(60),
  /** What sort of help it is: turning two down ends the sort. */
  kind: z.string().min(1).max(40),
  title: z.string().min(1).max(80),
  because: z.string().min(1).max(200),
  /** The words that make it, as you would say them. */
  say: z.string().min(1).max(600),
  /** What it would show right now, from what is on this computer. */
  sample: z.array(z.string().max(140)).max(3).optional(),
  at: z.number(),
});
export type Offer = z.infer<typeof OfferSchema>;

/** The background look: when, over how much, and with which agent. */
export const LookSchema = z.object({ at: z.number(), projects: z.number(), words: z.number(), with: z.string().max(80) });
export type OffersLook = z.infer<typeof LookSchema>;

// ---------------------------------------------------------------- counted here

export interface OpenPull {
  readonly number: number;
  readonly title: string;
  readonly project: string;
  readonly since: number;
}
export interface Signals {
  readonly now: number;
  /** What you wrote to your agents in the last two weeks, newest first. */
  readonly asked: ReadonlyArray<{ readonly text: string; readonly at: number }>;
  readonly pulls: readonly OpenPull[];
  /** What your whales do already, in their words. */
  readonly jobs: readonly string[];
}

const LOOK_BACK = 14 * DAY;
const OFTEN = 4;
const STALE = 5 * DAY;

interface Habit {
  readonly kind: string;
  readonly asks: RegExp;
  /** A whale with such a job is there already. */
  readonly has: RegExp;
  readonly title: string;
  readonly did: string;
  readonly say: string;
}
const HABITS: readonly Habit[] = [
  { kind: 'ci', asks: /\b(ci|checks?|tests?|build)\b[^.\n]{0,40}\b(pass(?:ed|ing)?|fail(?:ed|ing|s)?|green|red|broken?|status)\b/i, has: /\b(ci|tests? fail|checks?)\b/i, title: 'Watch the checks for you', did: 'asked about checks', say: 'When the checks fail on GitHub, find out why and get a fix ready for me to look at' },
  { kind: 'reviews', asks: /\b(review(?:er|ers|s)?|pr comments?|pull request comments?)\b/i, has: /\breview/i, title: 'Bring you the reviews', did: 'asked about reviews', say: 'When somebody reviews one of my pull requests, tell me what they want changed and get the changes ready' },
  { kind: 'catch-up', asks: /\b(what changed|catch me up|where (?:are|were) we|what(?:'|’)?s next|what did (?:we|i) do|summari[sz]e (?:the|today|yesterday))\b/i, has: /\b(brief|morning|sum(?:s|mary)? up)\b/i, title: 'Catch you up each morning', did: 'asked where things stand', say: 'Every weekday at 8, tell me what changed in my projects and what needs me first' },
  { kind: 'deps', asks: /\b(update|upgrade|bump)\b[^.\n]{0,30}\b(dependenc(?:y|ies)|packages?|deps)\b/i, has: /\b(dependenc|packages?)/i, title: 'Keep packages up to date', did: 'updated packages by hand', say: 'Every Monday at 9, look for package updates with security fixes in my projects and get them ready for me' },
];

/** What you do often enough that a whale could take it on: counted, so it costs no agent. */
export function habitOffers(s: Signals): Offer[] {
  const recent = s.asked.filter((a) => s.now - a.at < LOOK_BACK);
  const has = (re: RegExp): boolean => s.jobs.some((j) => re.test(j));
  const habits = HABITS.flatMap((h) => {
    const n = recent.filter((a) => h.asks.test(a.text)).length;
    return n >= OFTEN && !has(h.has) ? [{ n, offer: { id: `offer-${h.kind}`, kind: h.kind, title: h.title, because: `You ${h.did} ${n} times in the last two weeks`, say: h.say, at: s.now } }] : [];
  });
  const stale = s.pulls.filter((p) => s.now - p.since > STALE).sort((a, b) => a.since - b.since);
  const pulls = stale.length >= 2 && !has(/\bpull requests?\b/i) ? [{ n: OFTEN + stale.length, offer: { id: 'offer-stale-pulls', kind: 'stale-pulls', title: 'Move old pull requests along', because: `${stale.length} pull requests in your projects have been open for over five days`, say: 'Every weekday at 9, look at my pull requests that have been open for more than five days, say what holds each one up, and offer the next step', sample: stale.slice(0, 3).map((p) => `#${p.number} ${p.title}`.slice(0, 140)), at: s.now } }] : [];
  return [...habits, ...pulls].sort((a, b) => b.n - a.n).map((x) => x.offer);
}

/** What the page shows: the agent's first, one of a kind, never a kind you turned down twice or an offer you answered. */
export function offersShown(all: readonly Offer[], no: Readonly<Record<string, number>>, answered: readonly string[]): Offer[] {
  const seen = new Set<string>();
  return all.filter((o) => {
    if (seen.has(o.kind) || (no[o.kind] ?? 0) >= KIND_NO || answered.includes(o.id)) return false;
    seen.add(o.kind);
    return true;
  }).slice(0, OFFERS_MOST);
}

// ---------------------------------------------------------------- when your agent may look

const HOUR = 3_600_000;
export const LOOK = {
  /** Only this close to the weekly reset: what is left then is lost anyway. */
  beforeReset: 36 * HOUR,
  /** Percent used at most: a clear third is left. */
  weekMost: 65,
  fiveMost: 50,
  apart: 6.5 * DAY,
  /** Usage older than this says nothing about now. */
  fresh: 3 * HOUR,
} as const;

interface Window {
  readonly pct: number;
  readonly resetsAt?: number | undefined;
}
export interface LookInput {
  readonly on: boolean;
  readonly now: number;
  readonly lastAt: number | undefined;
  readonly usage: { readonly fiveHour?: Window | undefined; readonly week?: Window | undefined; readonly updatedAt: number } | undefined;
  /** An agent of yours works now. */
  readonly busy: boolean;
  /** On the battery, or saving power. */
  readonly saving: boolean;
  /** There is anything to look at. */
  readonly projects: number;
}
/** Why it doesn't look now; undefined: it may. What isn't known counts as no. */
export function whyNoLook(i: LookInput): string | undefined {
  if (!i.on) return 'turned off';
  if (!i.projects) return 'no projects';
  if (i.lastAt !== undefined && i.now - i.lastAt < LOOK.apart) return 'looked this week';
  if (i.busy || i.saving) return 'busy or saving power';
  const { usage } = i;
  if (!usage || i.now - usage.updatedAt > LOOK.fresh) return 'usage not known';
  const { week, fiveHour } = usage;
  if (!week || week.resetsAt === undefined || !fiveHour) return 'usage not known';
  const left = week.resetsAt - i.now;
  if (left <= 0 || left > LOOK.beforeReset) return 'not the end of the week';
  return week.pct > LOOK.weekMost || fiveHour.pct > LOOK.fiveMost ? 'not enough room' : undefined;
}

// ---------------------------------------------------------------- the one invitation

export interface InviteInput {
  /** Ever had a whale, here or on another computer of yours. */
  readonly hadWhale: boolean;
  readonly invited: boolean;
  /** Something is ready to be shown. */
  readonly offers: number;
  /** How much you have asked your agents here: somebody who only just came isn't invited. */
  readonly asked: number;
}
const KNOWS_BELUGA = 20;
export const mayInvite = (i: InviteInput): boolean => !i.hadWhale && !i.invited && i.offers > 0 && i.asked >= KNOWS_BELUGA;
