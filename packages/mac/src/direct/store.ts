/** What this browser keeps to find its computer again (docs/web.md, "Straight to your computer"): in its own database, as the key in it can't be read out. */

export interface Kept {
  /** Its own private key: usable here, never readable. */
  readonly key: CryptoKey;
  readonly pub: string;
  readonly computer: string;
  readonly secret: string;
  readonly points: readonly string[];
  readonly ice: readonly string[];
  /** It knows the computer by a scanned code alone (src/direct/code.ts): which one it has to be, whoever answers. `computer` isn't known yet. */
  readonly code?: string;
  /** The last time, only the way around worked. */
  readonly around?: boolean;
}

const open = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open('beluga-direct', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kept');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('No database'));
  });
async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const req = work(db.transaction('kept', mode).objectStore('kept'));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('No database'));
    });
  } finally {
    db.close();
  }
}
export const readKept = (): Promise<Kept | undefined> => run<Kept | undefined>('readonly', (s) => s.get('me') as IDBRequest<Kept | undefined>).catch(() => undefined);
export const keep = (kept: Kept): Promise<unknown> => run('readwrite', (s) => s.put(kept, 'me'));
export const forgetKept = (): Promise<unknown> => run('readwrite', (s) => s.clear()).catch(() => undefined);

/** Said in the page's storage too, as it's asked before anything can wait. */
const MARK = 'beluga.direct';
export const isDirect = (): boolean => {
  try {
    return localStorage.getItem(MARK) === '1';
  } catch {
    return false;
  }
};
export const markDirect = (on: boolean): void => {
  try {
    if (on) localStorage.setItem(MARK, '1');
    else localStorage.removeItem(MARK);
  } catch {
    // No storage here: it goes by its address.
  }
};
