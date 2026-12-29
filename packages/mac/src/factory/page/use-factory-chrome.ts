import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { FactoryChrome } from '@beluga/shared/factory-chrome.js';
import type { FactoryView, SignInTarget } from '@beluga/shared/factory.js';
import { toast, useBeluga } from '../../lib/beluga.js';

/** The Chromes on a factory, yours and its own, one answer for every screen that shows them. */

interface State {
  readonly chrome?: FactoryChrome;
  /** Its Beluga is from before this. */
  readonly older?: boolean;
}
const states = new Map<string, State>();
const askedAt = new Map<string, number>();
const listeners = new Set<() => void>();
const NONE: State = {};
const FRESH_MS = 10_000;
const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');
const put = (id: string, state: State): void => {
  states.set(id, state);
  for (const l of [...listeners]) l();
};

export async function askChrome(client: SocketClient, id: string, watching?: SignInTarget): Promise<FactoryChrome | undefined> {
  askedAt.set(id, Date.now());
  try {
    const chrome = FactoryChrome.parse(await client.call('factory.chrome.status', id, ...(watching ? [watching] : [])));
    put(id, { chrome });
    return chrome;
  } catch (err) {
    if (/^Unknown method|aren’t ready|Factories aren/.test(words(err))) put(id, { older: true });
    return undefined;
  }
}

type Act = 'factory.chrome.stop' | 'factory.chrome.remove' | 'factory.chrome.ask';

export function useFactoryChrome(factory: Pick<FactoryView, 'id' | 'online'>): State & { readonly act: (method: Act, args?: readonly unknown[], said?: string) => Promise<void>; readonly look: () => void } {
  const { home: client } = useBeluga();
  const { id, online } = factory;
  const state = useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => states.get(id) ?? NONE,
  );
  // The factory's own word changes with it, so a new view of the factory asks again.
  useEffect(() => {
    if (online && Date.now() - (askedAt.get(id) ?? 0) > FRESH_MS) void askChrome(client, id);
  }, [client, factory, id, online]);
  const act = useCallback(
    async (method: Act, args: readonly unknown[] = [], said?: string) => {
      try {
        put(id, { chrome: FactoryChrome.parse(await client.call(method, ...([id, ...args] as never))) });
        if (said) toast(client, said, 'success');
      } catch (err) {
        toast(client, words(err), 'error');
      }
    },
    [client, id],
  );
  const look = useCallback(() => void askChrome(client, id), [client, id]);
  return { ...state, act, look };
}
