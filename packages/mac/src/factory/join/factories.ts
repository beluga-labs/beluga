import { useEffect, useSyncExternalStore } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { type FactoryView, inFactory } from '@beluga/shared/factory.js';
import { useBeluga } from '../../lib/beluga.js';

/**
 * The factories this Beluga is in (BLG-1527), as `factory.list` says. No poll (BLG-1640): the daemon
 * keeps one link per factory, the factory pushes its changes on it, and the daemon's `factories`
 * state changes at once. The app asks `factory.list` (on this computer, never over the network)
 * once when a screen first shows them, each time that state changes, and right after a join or a
 * leave. One listener per daemon client, whatever the number of screens. A Beluga in no factory
 * gets [] and shows nothing new anywhere.
 */

let factories: readonly FactoryView[] = [];
let asking: Promise<void> | undefined;
/** A change heard while an ask was out: one more ask after it, so the last change is never missed. */
let again = false;
const following = new WeakSet<object>();
const listeners = new Set<() => void>();

const emit = (): void => {
  for (const l of [...listeners]) l();
};

/** Ask the daemon again (one ask at a time); an older daemon or an error leaves what was known. */
export function refreshFactories(client: SocketClient): Promise<void> {
  if (asking) {
    again = true;
    return asking;
  }
  asking = client
    .call('factory.list')
    .then(
      (list) => {
        const next = Array.isArray(list) ? (list as FactoryView[]) : [];
        if (JSON.stringify(next) === JSON.stringify(factories)) return;
        factories = next;
        emit();
      },
      () => undefined,
    )
    .finally(() => {
      asking = undefined;
      if (!again) return;
      again = false;
      void refreshFactories(client);
    });
  return asking;
}

/** The daemon's pushed `factories` state changing: ask once more. Started once per client. */
function follow(client: SocketClient): void {
  if (following.has(client)) return;
  following.add(client);
  let last = client.store.getState().factories;
  client.store.subscribe(() => {
    const now = client.store.getState().factories;
    if (now === last) return;
    last = now;
    void refreshFactories(client);
  });
  void refreshFactories(client);
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The factories you're in, kept fresh while this screen shows. */
export function useFactories(): readonly FactoryView[] {
  const { home: client } = useBeluga();
  useEffect(() => follow(client), [client]);
  return useSyncExternalStore(subscribe, () => factories);
}

/** The factories as last heard, outside React (a start sends what its work runs with: BLG-1572). */
export const currentFactories = (): readonly FactoryView[] => factories;

/** Whether you're in any factory: the one check every factory screen asks (shared/factory.ts inFactory). */
export const useInFactory = (): boolean => inFactory({ factories: useFactories() });
