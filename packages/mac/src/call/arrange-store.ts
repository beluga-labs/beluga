import { useSyncExternalStore } from 'react';
import { type Arrangement, NO_ARRANGEMENT } from './arrange.js';

/**
 * How you arranged the call you're in (BLG-1984), kept while it goes on: look at another page and
 * come back, and everything is where you put it. A new call starts fresh.
 */
let call: string | undefined;
let current: Arrangement = NO_ARRANGEMENT;
const subs = new Set<() => void>();
const subscribe = (fn: () => void): (() => void) => {
  subs.add(fn);
  return () => void subs.delete(fn);
};

export function arrange(id: string, patch: Partial<Arrangement>): void {
  current = { ...(call === id ? current : NO_ARRANGEMENT), ...patch };
  call = id;
  for (const fn of [...subs]) fn();
}

export const useArrangement = (id: string | undefined): Arrangement => useSyncExternalStore(subscribe, () => (id !== undefined && call === id ? current : NO_ARRANGEMENT));
