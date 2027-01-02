import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { webServed } from '../lib/boot.js';

/**
 * The ways back when a plugin breaks the window (docs/plugins.md, "When something breaks"):
 *  - a window opened with `?safe` loads none of them (Help › Reload Without Plugins, which the app's own menu does);
 *  - a mod that was starting when the window died is turned off the next time, by itself.
 */

const STARTING = 'beluga.mods.starting';
/** In a browser: those a page ended with once already. */
const ONCE = 'beluga.mods.ended';
/** A window that still answers this long after a mod started came through it. */
const ALIVE_MS = 4000;

export const safeWindow = (): boolean => new URLSearchParams(location.search).has('safe');

/** Load the window again with no plugin in it, or with them (`false`). */
export function reloadWindow(safe: boolean): void {
  const url = new URL(location.href);
  if (safe) url.searchParams.set('safe', '1');
  else url.searchParams.delete('safe');
  location.replace(url);
}

const read = (key = STARTING): readonly string[] => {
  try {
    const kept = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    return Array.isArray(kept) ? kept.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
const write = (ids: readonly string[], key = STARTING): void => (ids.length ? localStorage.setItem(key, JSON.stringify(ids)) : localStorage.removeItem(key));

/** Mods that were starting when the last window ended: turned off before any starts now. */
export async function turnOffCrashed(client: SocketClient): Promise<ReadonlySet<string>> {
  const ids = read();
  write([]);
  if (webServed()) return leftOut(ids);
  await Promise.all(ids.map((id) => client.api.plugins.modFailed(id, 'The window stopped while this mod started, so Beluga turned the plugin off.').catch(() => undefined)));
  return new Set(ids);
}

/**
 * In a browser a page often just ends (a phone takes its memory back, you close the tab), which says nothing of the mod,
 * and the plugin is on for the app on your computer too. So it stays on: only a mod that was starting both times before
 * is left out, of this page alone. The next one tries it again.
 */
function leftOut(ids: readonly string[]): ReadonlySet<string> {
  const before = read(ONCE);
  const twice = ids.filter((id) => before.includes(id));
  write(ids.filter((id) => !before.includes(id)), ONCE);
  return new Set(twice);
}

/** Note that a mod starts now; the note goes once the window has kept answering for a moment. */
export function markStarting(id: string): void {
  write([...new Set([...read(), id])]);
  setTimeout(() => {
    for (const key of [STARTING, ONCE]) write(read(key).filter((x) => x !== id), key);
  }, ALIVE_MS);
}
/** The window goes on purpose (a reload, a quit): not a crash. */
window.addEventListener('pagehide', () => write([]));
