import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { PlacesView } from '@beluga/core/sentinel/needs.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { useFactories } from '../../factory/join/factories.js';
import { toast, useApp, useBeluga } from '../../lib/beluga.js';

/**
 * Where your whales run and what each place lacks (sentinel.places), one answer for every screen
 * that shows it: asked when one first does, and again soon after something it is made of changed.
 */

let view: PlacesView | undefined;
let asking = false;
let again = false;
const listeners = new Set<() => void>();
const emit = (): void => {
  for (const l of [...listeners]) l();
};

async function ask(client: SocketClient): Promise<void> {
  if (asking) {
    again = true;
    return;
  }
  asking = true;
  try {
    view = (await client.call('sentinel.places')) as PlacesView;
  } catch {
    // A computer's page, or signed out: there is no list to show.
    view = undefined;
  }
  asking = false;
  emit();
  if (again) {
    again = false;
    void ask(client);
  }
}

const SOON_MS = 250;
/** What a place has changes there without a word: looked at again while a list is on screen. */
const LOOK_MS = 20_000;
const message = (err: unknown): string => (err instanceof Error ? err.message.replace(/^Error: /, '') : String(err));

/** What surely keeps a whale from running at a place, as last heard, before it is moved there. A factory's computer id is the start of its own. */
export async function stopsAt(client: SocketClient, whale: string, place: string): Promise<readonly string[]> {
  if (!view) await ask(client);
  const at = [...(view?.places ?? []), ...(view?.more ?? [])].find((p) => p.id.startsWith(place));
  return (at?.blocks ?? []).filter((b) => b.whale === whale && b.sure && b.kind !== 'only').map((b) => b.why);
}

export function usePlaces(): { readonly view: PlacesView | undefined; readonly setOrder: (ids: readonly string[]) => Promise<boolean> } {
  const { home: client } = useBeluga();
  const items = useApp((st) => st.sentinel.items);
  const cover = useApp((st) => st.sentinel.cover);
  const list = useApp((st) => st.prefs.whalePlaces);
  const factories = useFactories();
  useEffect(() => {
    const t = setTimeout(() => void ask(client), view ? SOON_MS : 0);
    return () => clearTimeout(t);
  }, [client, items, cover, list, factories]);
  useEffect(() => {
    const t = setInterval(() => void ask(client), LOOK_MS);
    return () => clearInterval(t);
  }, [client]);
  const now = useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => view,
  );
  const setOrder = useCallback(
    async (ids: readonly string[]) => {
      try {
        await client.call('sentinel.setPlaces', [...ids]);
        await ask(client);
        return true;
      } catch (err) {
        toast(client, message(err), 'error');
        return false;
      }
    },
    [client],
  );
  return { view: now, setOrder };
}
