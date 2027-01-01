import { type StatRange, statDay } from '../../../../../src/shared/stats.js';
import { type BoardDictation, type BoardPerson, type BoardRange, type LeaderboardView, boardDailyTotal } from '../../../../../src/shared/leaderboard.js';

/** How long you and your friends dictated, for the typing and speaking card: no points. */

export interface Dictated {
  readonly person: BoardPerson;
  readonly ms: number;
}

export interface DictationBoard {
  /** Everyone whose minutes are known, longest first. */
  readonly rows: readonly Dictated[];
  /** Friends whose minutes haven't come (an older Beluga, or not online together since): unknown, never zero. */
  readonly unknown: readonly string[];
}

export function dictationBoard(view: LeaderboardView, range: BoardRange, now: number): DictationBoard {
  const rows = view.people
    .filter((p) => p.dictation)
    .map((person): Dictated => ({ person, ms: boardDailyTotal(person.dictation, range, now) }))
    .sort((a, b) => b.ms - a.ms || (a.person.me ? -1 : b.person.me ? 1 : a.person.name.localeCompare(b.person.name)));
  return { rows, unknown: view.people.filter((p) => !p.me && !p.dictation).map((p) => p.name) };
}

/** The days to sum for the stats' range. Friends send about a year, so "all time" is their last year. */
export const boardRangeOf = (range: StatRange): BoardRange => (range === 'all' ? 'year' : range);

/** A step of someone's wave: the days it covers (as day keys) and how long they dictated in them. */
export interface WaveStep {
  readonly from: string;
  readonly to: string;
  readonly ms: number;
}

const STEPS: Readonly<Record<BoardRange, { readonly days: number; readonly each: number }>> = { week: { days: 7, each: 1 }, month: { days: 30, each: 1 }, year: { days: 365, each: 7 } };

/** When someone dictated over `range`, oldest first: a step a day, or a week for a year. The steps add up to their total. */
export function dictationWave(daily: BoardDictation | undefined, range: BoardRange, now: number): readonly WaveStep[] {
  const { days, each } = STEPS[range];
  const t = new Date(now);
  const keyOf = (ago: number): string => statDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() - ago, 12).getTime());
  return Array.from({ length: Math.ceil(days / each) }, (_, i) => {
    const last = i * each;
    const keys = Array.from({ length: Math.min(each, days - last) }, (_, k) => keyOf(last + k));
    return { from: keys.at(-1)!, to: keys[0]!, ms: keys.reduce((sum, key) => sum + (daily?.[key] ?? 0), 0) };
  }).reverse();
}

/** The wave as an SVG path in a `width` × `height` box, mirrored around its middle like a voice. `top` is the step that fills the height. */
export function wavePath(steps: readonly WaveStep[], top: number, width: number, height: number, thin = 1): string {
  const mid = height / 2;
  const step = width / steps.length;
  const points = [{ x: 0, h: thin }, ...steps.map((s, i) => ({ x: (i + 0.5) * step, h: Math.max(thin, top > 0 ? (s.ms / top) * mid : 0) })), { x: width, h: thin }];
  const along = (list: typeof points, side: 1 | -1): string =>
    list
      .slice(1)
      .map((p, i) => {
        const from = list[i]!;
        const half = (from.x + p.x) / 2;
        return `C${half.toFixed(1)} ${(mid + side * from.h).toFixed(1)} ${half.toFixed(1)} ${(mid + side * p.h).toFixed(1)} ${p.x.toFixed(1)} ${(mid + side * p.h).toFixed(1)}`;
      })
      .join('');
  return `M0 ${mid - thin}${along(points, -1)}L${width} ${mid + thin}${along([...points].reverse(), 1)}Z`;
}
