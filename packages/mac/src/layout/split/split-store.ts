import { useSyncExternalStore } from 'react';
import { NO_SPLIT, type SplitState, savedSplit } from './split-model.js';

/**
 * The window's chats side by side (split-model.ts), kept for the window and saved between
 * launches (the chats and their widths; Full Screen starts off).
 */

const KEY = 'beluga.split.v1';

let state: SplitState = load();
const listeners = new Set<() => void>();
let nextId = 0;

function load(): SplitState {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? savedSplit(JSON.parse(raw)) : NO_SPLIT;
  } catch {
    return NO_SPLIT;
  }
}

function save(next: SplitState): void {
  try {
    if (next.panes.length < 2) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify({ panes: next.panes.map((p) => ({ view: p.view })), focus: next.focus, sizes: next.sizes }));
  } catch {
    // Private mode, or full: the split just isn't kept.
  }
}

export const getSplit = (): SplitState => state;

export function setSplit(next: SplitState): void {
  if (next === state) return;
  const was = state;
  state = next.panes.length < 2 ? (was.panes.length ? NO_SPLIT : was) : next;
  if (state === was) return;
  save(state);
  for (const l of [...listeners]) l();
}

export const subscribeSplit = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** A new pane's id (its React key). */
export const newPaneId = (): string => `pane-${++nextId}`;

export function useSplit<T>(pick: (s: SplitState) => T): T {
  return useSyncExternalStore(subscribeSplit, () => pick(state));
}
