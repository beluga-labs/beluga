import * as Local from 'expo-local-authentication';
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import { calls } from './link/calls';
import type { HomeView } from './link/protocol';
import { kv } from './kv';
import { store } from './store';

/**
 * Full Beluga (BLG-2000): the computer's own Beluga, the page a browser shows there, in a web view inside this app
 * (components/FullLayer.tsx), through the app's encrypted link. Companion is the app's other face, and the one it
 * starts with. Off until the computer allows this phone, and it asks for your fingerprint (or the phone's lock) each
 * time it opens, as it can do everything the computer's Beluga can.
 *
 * Once opened it stays, hidden or shown, so coming back is at once: only the app going away for good ends it.
 */

export interface FullState {
  /** The web view is there (shown or not). */
  readonly mounted: boolean;
  readonly shown: boolean;
  /** Away long enough that it asks again before it shows. */
  readonly locked: boolean;
  /** http://127.0.0.1:<port>, and where the web view starts under it (with this run's secret). */
  readonly origin?: string;
  readonly entry?: string;
  /** The page has drawn itself. */
  readonly ready: boolean;
  /** It didn't load: said, with a way to try again. */
  readonly failed?: boolean;
  /** The page's own colours, for the bars around it. */
  readonly bg?: string;
  readonly dark?: boolean;
}

/** Away this long, it asks for the lock again. */
const ASK_AGAIN_MS = 5 * 60_000;
const PORT = 'full.port';
const START = 'full.start';
const WARM = 'full.warm';

let state: FullState = { mounted: false, shown: false, locked: false, ready: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<FullState>): void => {
  state = { ...state, ...patch };
  for (const l of [...listeners]) l();
};
/** What the page is told (FullLayer has the web view). */
type ToPage = { readonly t: 'back' } | { readonly t: 'link' } | { readonly t: 'forget' } | { readonly t: 'camera'; readonly ok: boolean } | { readonly t: 'go'; readonly topic?: string; readonly need?: string };
const pageListeners = new Set<(m: ToPage) => void>();
let waitingGo: Extract<ToPage, { t: 'go' }> | undefined;
let hiddenAt: number | undefined;
let opening = false;

export const useFull = (): FullState => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => state);
export const fullNow = (): FullState => state;

/** Whether the computer this app is paired with lets this phone: undefined, it can't say (older, or not heard from yet). */
export const fullAllowed = (): 'on' | 'off' | undefined => (store.view<HomeView>('home')?.data.mac as HomeView['mac'] | undefined)?.full;

/** The same for a screen, drawn again when the computer says otherwise. */
export const useFullAllowed = (): 'on' | 'off' | undefined => useSyncExternalStore((fn) => store.subscribe('view:home', fn), fullAllowed);

/** The app starts in Full Beluga. */
export const startsFull = (): boolean => kv.get<boolean>(START) === true;
export function setStartsFull(on: boolean): void {
  kv.set(START, on);
  set({});
}

/** Whether this phone has a lock to ask for. One without can't open it. */
async function hasLock(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  if ((await Local.getEnrolledLevelAsync()) !== Local.SecurityLevel.NONE) return true;
  store.toast({ text: 'Set a screen lock on this phone first: Full Beluga can do everything your computer’s Beluga can.', tone: 'warn' });
  return false;
}

/** The phone's own lock: fingerprint, face, or its code. */
const unlock = async (): Promise<boolean> => (await hasLock()) && (await Local.authenticateAsync({ promptMessage: 'Open Full Beluga', cancelLabel: 'Cancel' })).success;

/** Open it (or come back to it), on what a notification was about when it says so. */
export async function openFull(at?: { topic?: string; need?: string }): Promise<boolean> {
  if (opening) return false;
  const w = store.words();
  const allowed = fullAllowed();
  if (!store.canFull()) return store.toast({ text: `Full Beluga needs the real link to ${w.your}.`, tone: 'info' }), false;
  if (!state.mounted && allowed === undefined) return store.toast({ text: store.getState().phase === 'open' ? `Update Beluga on ${w.your} to open it here.` : `${w.Your} is away. Full Beluga opens when it’s back.`, tone: 'info' }), false;
  if (!state.mounted && allowed === 'off') return false;
  opening = true;
  try {
    if (!(await hasLock())) return false;
    await ending;
    if (at) waitingGo = { t: 'go', ...at };
    if (!state.origin) {
      const { origin, entry, port } = await store.fullBase(kv.get<number>(PORT));
      // The same port each time: the web view keeps what it has by its address.
      kv.set(PORT, port);
      set({ origin, entry });
    }
    hiddenAt = undefined;
    // Its page loads behind the lock while you open that, so it's there when you're through.
    set({ mounted: true, shown: true, locked: true });
    if (!(await unlock())) {
      waitingGo = undefined;
      return leaveFull(), false;
    }
    set({ locked: false });
    if (state.ready) goNow();
    return true;
  } catch (e) {
    store.toast({ text: (e as Error).message, tone: 'error' });
    return false;
  } finally {
    opening = false;
  }
}

/** Back to Companion: it stays as it is behind it. */
export function leaveFull(): void {
  hiddenAt ??= Date.now();
  set({ shown: false });
}

/** It's ending: out of sight, and its page is clearing what it kept. */
let ending: Promise<void> | undefined;
/** It can't go on (taken back on the computer, signed out): nothing of it stays on screen, nor in the web view's storage. */
export function endFull(why?: string): void {
  if (ending || (!state.mounted && !state.origin)) return;
  const was = state.shown;
  for (const l of pageListeners) l({ t: 'forget' });
  store.fullStop();
  waitingGo = undefined;
  set({ shown: false, locked: false, ready: false });
  ending = new Promise((resolve) =>
    setTimeout(() => {
      ending = undefined;
      set({ mounted: false, origin: undefined, entry: undefined });
      resolve();
    }, 300),
  );
  if (why && was) store.toast({ text: why, tone: 'info' });
}

export const pageReady = (): void => {
  set({ ready: true, failed: false });
  if (!state.locked) goNow();
};
/** The page starts to load (again), or didn't. */
export const pageLoads = (ok: boolean): void => set(ok ? { failed: false } : { failed: true, ready: false });
export const pageLook = (bg: string, dark: boolean): void => void (state.bg !== bg || state.dark !== dark ? set({ bg, dark }) : undefined);

function goNow(): void {
  const go = waitingGo;
  waitingGo = undefined;
  if (go) for (const l of pageListeners) l(go);
}
export function onToPage(l: (m: ToPage) => void): () => void {
  pageListeners.add(l);
  return () => void pageListeners.delete(l);
}
/** The page asked whether it may use the camera. */
export const tellCamera = (ok: boolean): void => {
  for (const l of pageListeners) l({ t: 'camera', ok });
};
export const askBack = (): void => {
  for (const l of pageListeners) l({ t: 'back' });
};

/** Ask the computer to allow it: a notice shows there. */
export async function askToAllow(): Promise<void> {
  const w = store.words();
  try {
    await store.call(calls.askFull(), { queue: false });
    store.toast({ text: `Asked. Allow it on ${w.your}: Settings › Devices › Phone › Full Beluga.`, tone: 'ok' });
  } catch (e) {
    store.toast({ text: (e as Error).message, tone: 'error' });
  }
}

/** The port it had last: what the web view keeps goes by its address. */
export const fullPort = (): number | undefined => kv.get<number>(PORT);
export const keepFullPort = (port: number): void => kv.set(PORT, port);

/** The files it loads with are kept ahead of time, once for each version of Beluga on the computer. */
export const warmed = (version: string | undefined): boolean => !version || kv.get<string>(WARM) === version;
export const setWarmed = (version: string): void => kv.set(WARM, version);

let started = false;
/** Once, at the app's start. */
export function startFull(): void {
  if (started || Platform.OS === 'web') return;
  started = true;
  store.subscribe('full.off', () => endFull(`Full Beluga was turned off for this phone on ${store.words().your}.`));
  // Signed out, or another computer: nothing of the last one stays.
  let mode = store.getState().mode;
  let phase = store.getState().phase;
  let first = startsFull();
  const follow = (): void => {
    const s = store.getState();
    if (s.mode !== mode) {
      mode = s.mode;
      endFull();
    }
    if (s.phase === 'open' && phase !== 'open') for (const l of pageListeners) l({ t: 'link' });
    phase = s.phase;
    if (fullAllowed() === 'off' && state.mounted) endFull(`Full Beluga was turned off for this phone on ${store.words().your}.`);
    // It starts here, when you chose that, as soon as the computer says it may.
    if (first && fullAllowed() !== undefined) {
      first = false;
      if (fullAllowed() === 'on' && AppState.currentState === 'active') void openFull();
    }
  };
  store.subscribe('state', follow);
  store.subscribe('view:home', follow);
  AppState.addEventListener('change', (s) => {
    if (s === 'background') hiddenAt ??= Date.now();
    else if (s === 'active') {
      const away = hiddenAt === undefined ? 0 : Date.now() - hiddenAt;
      if (!state.shown) return;
      hiddenAt = undefined;
      if (away >= ASK_AGAIN_MS) set({ locked: true });
    }
  });
}
/** The lock is asked for again, over the page. */
export async function unlockFull(): Promise<void> {
  if (opening) return;
  opening = true;
  try {
    if (!(await unlock())) return;
    set({ locked: false });
    if (state.ready) goNow();
  } finally {
    opening = false;
  }
}
