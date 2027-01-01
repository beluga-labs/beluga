import { useEffect, useSyncExternalStore } from 'react';
import { type Dictated, historyOf, stillKept } from './dictation-history-model.js';
import { getPrefs } from './prefs.js';

/**
 * Your past dictations (Settings › Voice › History), off until you turn it on. They're kept in this
 * window's own storage, which the pill's window shares: never sent anywhere, never logged. What's
 * older than you chose is deleted as the list is read, and every hour (dictation.ts), also once it's off.
 */

const KEY = 'beluga.dictation-history.v1';
/** The history's own shortcut, among the talk shortcuts (shortcut-owners.ts, voice_pill.rs). */
export const HISTORY_ID = 'history';
/** The pill asks Beluga's window for Settings › Voice. */
export const VOICE_SETTINGS = 'beluga:voice-settings';
export const DEFAULT_HISTORY_SHORTCUT = 'Alt+Shift+Space';

let entries: readonly Dictated[] = [];
let raw: string | null = null;
const subs = new Set<() => void>();

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    // No storage here (a private window): there's no history.
    return null;
  }
}

/** → saved. */
function write(next: readonly Dictated[]): boolean {
  const text = next.length ? JSON.stringify(next) : null;
  try {
    if (text === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, text);
  } catch {
    return false;
  }
  show(next, text);
  return true;
}
function show(next: readonly Dictated[], text: string | null): void {
  if (text === raw) return;
  raw = text;
  entries = next;
  for (const f of [...subs]) f();
}

/** The list as it is now (the other window may have added to it), without what's too old. */
export function freshHistory(): readonly Dictated[] {
  const text = read();
  const all = historyOf(text);
  const kept = stillKept(all, getPrefs().voiceHistoryKeep, Date.now());
  if (kept.length < all.length) write(kept);
  else show(all, text);
  return entries;
}

/** Something you dictated was written down. Nothing is kept while the history is off. */
export function rememberDictation(text: string): void {
  if (!getPrefs().voiceHistory || !text.trim()) return;
  const now = Date.now();
  const next = stillKept([{ id: crypto.randomUUID(), text, at: now }, ...freshHistory()], getPrefs().voiceHistoryKeep, now);
  // Storage full: the older half makes room for it.
  if (!write(next)) write(next.slice(0, Math.ceil(next.length / 2)));
}

/** One of them, gone → the way to take that back. */
export function forgetDictation(id: string): () => void {
  const had = freshHistory().filter((e) => e.id === id);
  write(entries.filter((e) => e.id !== id));
  return () => putBack(had);
}
const putBack = (had: readonly Dictated[]): void => void write(stillKept([...freshHistory(), ...had].sort((a, b) => b.at - a.at), getPrefs().voiceHistoryKeep, Date.now()));

/** All of it, gone → the way to take that back. */
export function forgetAllDictations(): () => void {
  const had = freshHistory();
  write([]);
  return () => putBack(had);
}

export function useDictationHistory(): readonly Dictated[] {
  useEffect(() => {
    freshHistory();
    const heard = (e: StorageEvent): void => {
      if (e.key === KEY || e.key === null) freshHistory();
    };
    window.addEventListener('storage', heard);
    return () => window.removeEventListener('storage', heard);
  }, []);
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    () => entries,
  );
}

/* ---------- The sheet in Beluga's window (chat/DictationHistory.tsx) ---------- */

/** Where you were typing when it opened. */
export interface PasteSpot {
  /** Puts the words there. False: it's gone. */
  readonly put: (words: string) => boolean;
  /** Where it is on the screen. */
  readonly at: () => DOMRect | undefined;
}
/** `spot`: none when you weren't in a text field and no message box is on screen. */
export interface HistoryOpen {
  readonly spot?: PasteSpot | undefined;
}
let open: HistoryOpen | undefined;
const openSubs = new Set<() => void>();
function setOpen(next: HistoryOpen | undefined): void {
  open = next;
  for (const f of [...openSubs]) f();
}
export const openHistorySheet = (spot: PasteSpot | undefined): void => setOpen({ spot });
export const closeHistorySheet = (): void => setOpen(undefined);
export const historySheetOpen = (): boolean => open !== undefined;
export const useHistorySheet = (): HistoryOpen | undefined =>
  useSyncExternalStore(
    (f) => {
      openSubs.add(f);
      return () => void openSubs.delete(f);
    },
    () => open,
  );
