/**
 * The rules of the dictation history, without a window so they can be tested: what a saved list
 * holds that still makes sense, how long an entry stays, and what a search finds.
 */

export interface Dictated {
  readonly id: string;
  readonly text: string;
  /** When it was written down. */
  readonly at: number;
}

/** How long entries stay, in days (0: until you delete them). */
export const KEEP_DAYS = [1, 7, 30, 90, 0] as const;
export type KeepDays = (typeof KEEP_DAYS)[number];
export const DEFAULT_KEEP: KeepDays = 7;
export const keepDaysOf = (saved: unknown): KeepDays => KEEP_DAYS.find((d) => d === saved) ?? DEFAULT_KEEP;

/** The window's storage is small and shared: at most this many entries, and this many characters in all. */
export const MOST_ENTRIES = 500;
export const MOST_CHARS = 1_000_000;
const DAY_MS = 86_400_000;

/** A saved list, newest first; anything that isn't an entry is dropped. */
export function historyOf(raw: string | null): readonly Dictated[] {
  if (!raw) return [];
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(saved)) return [];
  return saved
    .flatMap((x: unknown): Dictated[] => {
      const e = (x && typeof x === 'object' ? x : {}) as Partial<Record<keyof Dictated, unknown>>;
      return typeof e.id === 'string' && typeof e.text === 'string' && e.text && typeof e.at === 'number' && Number.isFinite(e.at) ? [{ id: e.id, text: e.text, at: e.at }] : [];
    })
    .sort((a, b) => b.at - a.at);
}

/** What stays now: not older than you chose, and within the room there is (the newest always stays). */
export function stillKept(entries: readonly Dictated[], keep: KeepDays, now: number): readonly Dictated[] {
  const fresh = (keep === 0 ? entries : entries.filter((e) => now - e.at < keep * DAY_MS)).slice(0, MOST_ENTRIES);
  let chars = 0;
  const full = fresh.findIndex((e, i) => (chars += e.text.length) > MOST_CHARS && i > 0);
  return full < 0 ? fresh : fresh.slice(0, full);
}

const wordsOf = (query: string): readonly string[] => query.split(/\s+/).filter(Boolean);
/** The word as it is, not a pattern. An i with or without its dot is one letter: a search doesn't tell large from small, and Turkish has both. */
const literal = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[iıİI]/g, '[iıİI]');

/** The entries with every word of the search in them. */
export function findDictated(entries: readonly Dictated[], query: string): readonly Dictated[] {
  const words = wordsOf(query).map((w) => new RegExp(literal(w), 'iu'));
  return words.length ? entries.filter((e) => words.every((w) => w.test(e.text))) : entries;
}

/** Where the search's words are in a text, in order. */
export function foundIn(text: string, query: string): ReadonlyArray<readonly [number, number]> {
  const words = [...wordsOf(query)].sort((a, b) => b.length - a.length).map(literal);
  return words.length ? [...text.matchAll(new RegExp(words.join('|'), 'giu'))].map((m) => [m.index, m.index + m[0].length] as const) : [];
}

/** A row has one line: it begins a little before what was found, when that's further on. */
const LEAD = 14;
const FAR = 30;
export function lineOf(text: string, query: string): string {
  const line = text.replace(/\s+/g, ' ');
  const at = foundIn(line, query)[0]?.[0] ?? 0;
  if (at < FAR) return line;
  const from = line.indexOf(' ', at - LEAD) + 1;
  return `…${line.slice(from > 0 && from <= at ? from : at)}`;
}

export interface Day {
  readonly label: string;
  readonly entries: readonly Dictated[];
}

/** The entries by the day you said them, newest first: today, yesterday, a weekday, then the date. */
export function byDay(entries: readonly Dictated[], now: number): readonly Day[] {
  const startOf = (at: number): number => new Date(at).setHours(0, 0, 0, 0);
  const today = startOf(now);
  const label = (at: number): string => {
    // Rounded: a day when the clocks change isn't 24 hours.
    const ago = Math.round((today - startOf(at)) / DAY_MS);
    if (ago <= 0) return 'Today';
    if (ago === 1) return 'Yesterday';
    const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
    return new Date(at).toLocaleDateString(undefined, ago < 7 ? { weekday: 'long' } : { month: 'long', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
  };
  const days = new Map<number, Dictated[]>();
  for (const e of entries) {
    const day = Math.min(today, startOf(e.at));
    const its = days.get(day);
    if (its) its.push(e);
    else days.set(day, [e]);
  }
  return [...days].map(([day, its]) => ({ label: label(day), entries: its }));
}

// Made once: a search draws the rows again at every letter.
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
export const clockOf = (at: number): string => CLOCK.format(at);
