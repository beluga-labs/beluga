import type { Kept } from '../../mac/src/direct/store.js';

/**
 * What the start page keeps on this phone (docs/web.md, "The start page"): each computer it was let in to, and which one
 * is open now. Used by the page, its worker and Beluga's own page. Each computer's data stays with that computer's: the
 * next one opened never sees it (`enter` in open.ts).
 */
export interface Home {
  /** From the computer's public key (src/direct/code.ts). */
  readonly id: string;
  readonly name: string;
  readonly link: Kept;
  /** What its page needs in it, and until when it may show before the computer is asked. 0: the password comes first. */
  readonly page?: { readonly data: object; readonly until: number; readonly build: string; readonly version: string };
  readonly at: number;
}

const open = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open('beluga-start', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('computers', { keyPath: 'id' });
      req.result.createObjectStore('words');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('No database'));
  });
async function run<T>(store: 'computers' | 'words', mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const req = work(t.objectStore(store));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error ?? new Error('No database'));
    });
  } finally {
    db.close();
  }
}

export const homes = async (): Promise<readonly Home[]> => ((await run('computers', 'readonly', (s) => s.getAll())) as Home[]).sort((a, b) => b.at - a.at);
export const homeOf = (id: string): Promise<Home | undefined> => run('computers', 'readonly', (s) => s.get(id)) as Promise<Home | undefined>;
export const keepHome = (home: Home): Promise<unknown> => run('computers', 'readwrite', (s) => s.put(home));
/** Change a part of it, as it is now; nothing when it was forgotten meanwhile. */
export async function changeHome(id: string, part: Partial<Omit<Home, 'id'>>): Promise<Home | undefined> {
  const was = await homeOf(id);
  if (!was) return undefined;
  const next = { ...was, ...part };
  await keepHome(next);
  return next;
}
/** Nothing of it stays: its key and its data, and, when it was the one that opens, what its Beluga kept in this page. */
export async function forgetHome(id: string): Promise<void> {
  await run('computers', 'readwrite', (s) => s.delete(id));
  if ((await word('current')) !== id) return;
  await say('current', undefined);
  await say('start', undefined);
  empty();
  await quiet();
}
/** Another computer is the one that opens now: told to every tab, before anything of the last one is taken away. */
const SWITCH = 'beluga-start';
export function switched(id: string): Promise<void> {
  const all = new BroadcastChannel(SWITCH);
  all.postMessage(id);
  return new Promise((r) => setTimeout(() => (all.close(), r()), 150));
}
export const onSwitch = (hear: (id: string) => void): void => void new BroadcastChannel(SWITCH).addEventListener('message', (e: MessageEvent<unknown>) => void (typeof e.data === 'string' && hear(e.data)));
/** Notifications come from the computer that is open: the last one can't send any more. */
export async function quiet(): Promise<void> {
  const reg = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  await (await reg?.pushManager?.getSubscription().catch(() => null))?.unsubscribe().catch(() => false);
}

/** What Beluga's own page keeps belongs to the computer it was open on. */
export function empty(): void {
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    // No storage here.
  }
}

/** Small things: `current`, the computer that is open; `start`, which of the two Belugas opens; `removed`, the name of one that was removed on the computer, to be said once. */
type Word = 'current' | 'start' | 'removed';
export const word = (name: Word): Promise<string | undefined> => run('words', 'readonly', (s) => s.get(name)) as Promise<string | undefined>;
export const say = (name: Word, value: string | undefined): Promise<unknown> => run('words', 'readwrite', (s) => (value === undefined ? s.delete(name) : s.put(value, name)) as IDBRequest<unknown>);
export const currentHome = async (): Promise<Home | undefined> => {
  const id = await word('current');
  return id === undefined ? undefined : homeOf(id);
};
