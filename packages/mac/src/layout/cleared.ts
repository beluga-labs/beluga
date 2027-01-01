import { useSyncExternalStore } from 'react';
import type { DomainState } from '@beluga/core/store.js';

/**
 * What you just cleared in the bell, hidden from the click on: a busy computer can take a while to
 * answer. Kept per computer (its client), until its own state has had time to say the same. When it
 * says no, the rows are back (and the client tells why).
 */
export interface Cleared {
  readonly notices?: readonly number[];
  readonly needs?: readonly string[];
}

/** After the answer, its state still has to reach this window. */
const CATCH_UP_MS = 3_000;
const NONE: readonly Cleared[] = [];

let hidden: ReadonlyMap<object, readonly Cleared[]> = new Map();
const listeners = new Set<() => void>();

const set = (client: object, next: readonly Cleared[]): void => {
  hidden = new Map([...hidden].filter(([c]) => c !== client).concat(next.length ? [[client, next]] : []));
  for (const l of [...listeners]) l();
};

/** Hide these now, while `call` clears them there. */
export function clearAhead(client: object, what: Cleared, call: () => Promise<unknown>): void {
  set(client, [...clearedOn(client), what]);
  const back = (): void => set(client, clearedOn(client).filter((c) => c !== what));
  call().then(
    () => setTimeout(back, CATCH_UP_MS),
    () => back(),
  );
}

export const clearedOn = (client: object): readonly Cleared[] => hidden.get(client) ?? NONE;

export const onCleared = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useCleared = (client: object): readonly Cleared[] => useSyncExternalStore(onCleared, () => clearedOn(client));

/** `state` without what you just cleared. */
export function lessCleared<S extends Pick<DomainState, 'inbox' | 'dismissedNeeds'>>(state: S, cleared: readonly Cleared[]): S {
  if (!cleared.length) return state;
  const notices = new Set(cleared.flatMap((c) => c.notices ?? []));
  const needs = cleared.flatMap((c) => c.needs ?? []);
  return {
    ...state,
    ...(notices.size ? { inbox: state.inbox.filter((n) => !notices.has(n.id)) } : {}),
    ...(needs.length ? { dismissedNeeds: [...(state.dismissedNeeds ?? []), ...needs] } : {}),
  };
}
