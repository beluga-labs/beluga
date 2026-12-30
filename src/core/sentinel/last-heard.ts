import type { RunSummary, Sentinel, SentinelState } from './model.js';

/**
 * Whether a whale is really watching (docs/sentinel-bots.md, Last heard). One whose next look is
 * well past has gone silent: its place can't be reached, or nothing runs it. It says when it was
 * last heard instead of looking as if all were well. Pure and browser-safe.
 */
export interface Silent {
  /** When it last did something (none: never here). */
  readonly at?: number;
  readonly why: string;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
/** A look may be this late before it counts: a computer that wakes up catches up within minutes. */
const LATE_MS = 45 * MIN;

type Seen = Pick<SentinelState, 'nextAt' | 'live'> & { readonly runs: ReadonlyArray<Pick<RunSummary, 'id' | 'sentinelId' | 'startedAt' | 'endedAt'>> };

/** Undefined: it watches, sleeps, or has no time it should have looked at. */
export function silentOf(state: Seen, s: Pick<Sentinel, 'id' | 'paused' | 'from' | 'away'>, now: number): Silent | undefined {
  if (s.paused || s.away) return undefined;
  const next = state.nextAt[s.id];
  if (next === undefined || now - next < LATE_MS) return undefined;
  const mine = state.runs.filter((r) => r.sentinelId === s.id);
  if (mine.some((r) => state.live[r.id])) return undefined;
  const last = mine.reduce<number | undefined>((m, r) => Math.max(m ?? 0, r.endedAt ?? r.startedAt), undefined);
  return { ...(last !== undefined ? { at: last } : {}), why: s.from ? `${s.from.name} can’t be reached` : 'It missed its last look' };
}

/** "3 days ago". */
export function agoWords(at: number, now: number): string {
  const ms = Math.max(0, now - at);
  const of = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (ms < HOUR) return of(Math.max(1, Math.round(ms / MIN)), 'minute');
  if (ms < 24 * HOUR) return of(Math.round(ms / HOUR), 'hour');
  return of(Math.round(ms / (24 * HOUR)), 'day');
}

/** "Last heard 3 days ago. lucebox can’t be reached" */
export const silentWords = (x: Silent, now: number): string => `${x.at === undefined ? 'Not heard yet' : `Last heard ${agoWords(x.at, now)}`}. ${x.why}`;
