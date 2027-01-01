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

/** The entries with every word of the search in them. */
export function findDictated(entries: readonly Dictated[], query: string): readonly Dictated[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? entries.filter((e) => words.every((w) => e.text.toLocaleLowerCase().includes(w))) : entries;
}
