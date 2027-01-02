/**
 * Beluga's page inside the phone app (Full Beluga, BLG-2000): the daemon's page says so (`phone` in its data block,
 * src/daemon/web-page.ts). The app around it does what a page in a web view can't: open links in the phone's own
 * apps, copy, save files, the phone's little taps, the colour of its bars. What they say to each other is all here;
 * the app's side is packages/companion/components/FullLayer.tsx. Nothing here is in the desktop app or a browser.
 */

type ToApp =
  | { readonly t: 'ready' }
  | { readonly t: 'look'; readonly bg: string; readonly dark: boolean }
  | { readonly t: 'companion' }
  | { readonly t: 'open'; readonly url: string }
  /** May the page use the camera? The app asks Android, and says. */
  | { readonly t: 'camera' }
  | { readonly t: 'copy'; readonly text: string }
  | { readonly t: 'haptic'; readonly kind?: 'tap' | 'ok' | 'warn' }
  | { readonly t: 'save'; readonly url: string; readonly name: string }
  /** A file the page made itself (a table as CSV, a picture), in base64. */
  | { readonly t: 'data'; readonly name: string; readonly b64: string };

/** What the app says: the phone's Back, its link is there again, go to what a notification was about. */
export type FromApp = { readonly t: 'back' } | { readonly t: 'link' } | /** It was taken back, or you signed out: nothing of it stays on the phone. */ { readonly t: 'forget' } | { readonly t: 'camera'; readonly ok: boolean } | { readonly t: 'go'; readonly topic?: string; readonly need?: string };

interface Bridge {
  ReactNativeWebView?: { postMessage(text: string): void };
  belugaPhone?: (m: FromApp) => void;
}
const bridge = globalThis as Bridge;

/** What the daemon said of this page (src/daemon/web-page.ts). */
const page = ((): { phone?: boolean; companion?: boolean } => {
  if (typeof document === 'undefined') return {};
  try {
    return JSON.parse(document.getElementById('beluga-web')?.textContent ?? '{}') as { phone?: boolean; companion?: boolean };
  } catch {
    return {};
  }
})();
const inside = page.phone === true;

export const inPhoneApp = (): boolean => inside && bridge.ReactNativeWebView !== undefined;
/** In a browser, Companion is a page beside this one (/companion/, docs/web.md). */
export const companionBeside = (): boolean => !inside && page.companion === true;
/** To Companion: the phone app's own, or the page beside this one. public/web-start.js reads the mark a tab has while it's here on purpose. */
export function toCompanion(): void {
  if (inPhoneApp()) return tellApp({ t: 'companion' });
  sessionStorage.removeItem('beluga.start.full');
  location.assign('/companion/');
}
export const tellApp = (m: ToApp): void => bridge.ReactNativeWebView?.postMessage(JSON.stringify(m));
/** A little tap, in the phone app only. */
export const tick = (kind: 'tap' | 'ok' | 'warn' = 'tap'): void => (inPhoneApp() ? tellApp({ t: 'haptic', kind }) : undefined);

/** Hear the app. What it says before anything listens waits. */
const waiting: FromApp[] = [];
const listeners = new Set<(m: FromApp) => void>();
if (inside) {
  bridge.belugaPhone = (m) => {
    // The link is there again: a dropped screen comes back now, not at its next try (ipc/socket-client.ts).
    if (m.t === 'link') return void document.dispatchEvent(new Event('beluga:link-up'));
    if (m.t === 'forget') {
      localStorage.clear();
      return void sessionStorage.clear();
    }
    if (!listeners.size) return void waiting.push(m);
    for (const l of [...listeners]) l(m);
  };
}
export function onApp(l: (m: FromApp) => void): () => void {
  listeners.add(l);
  for (const m of waiting.splice(0)) l(m);
  return () => void listeners.delete(l);
}

/** Android's own web view has the camera in its picker only once the app may use it. */
export const askCamera = (): Promise<boolean> =>
  new Promise((resolve) => {
    const off = onApp((m) => {
      if (m.t !== 'camera') return;
      off();
      resolve(m.ok);
    });
    tellApp({ t: 'camera' });
  });
