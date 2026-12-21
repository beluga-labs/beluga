import { useSyncExternalStore } from 'react';
import { primaryKey } from './shortcuts-model.js';

/**
 * Undo without asking first: something you did that's easy to take back can be taken back
 * with ⌘Z for a few seconds. Most actions show nothing (no toasts in the app, BLG-1411); a
 * settle, a Remind Me Later and an archive also show the Undo bar (lib/UndoBar.tsx) for that time.
 */
export interface Undoable {
  readonly id: number;
  readonly text: string;
  readonly undo: () => void;
  /** The Undo bar shows it. */
  readonly bar: boolean;
}

export const UNDO_MS = 6000;
let current: Undoable | undefined;
let nextId = 1;
const listeners = new Set<() => void>();

/** `text` says what was done (on the bar, with `bar`). A new one replaces the last. */
export function showUndo(text: string, undo: () => void, opts: { readonly bar?: boolean } = {}): void {
  const id = nextId++;
  set({ id, text, undo, bar: opts.bar === true });
  setTimeout(() => {
    if (current?.id === id) set(undefined);
  }, UNDO_MS);
}

/** Takes back the last undoable action, while it is still fresh. */
export function undoNow(): void {
  const was = current;
  if (!was) return;
  set(undefined);
  was.undo();
}

/** The undoable action now, for the bar. */
export function useUndoable(): Undoable | undefined {
  return useSyncExternalStore(subscribe, () => current);
}

/** ⌘Z takes it back, unless you are typing. */
export function undoKey(e: KeyboardEvent): boolean {
  if (!current || !primaryKey(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || editing(document.activeElement)) return false;
  e.preventDefault();
  undoNow();
  return true;
}

function set(next: Undoable | undefined): void {
  current = next;
  for (const l of [...listeners]) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

const editing = (el: Element | null): boolean => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable);
