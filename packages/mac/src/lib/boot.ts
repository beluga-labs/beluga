import type { Capabilities } from '@beluga/ipc/socket-client.js';
import { SocketClient } from '@beluga/ipc/socket-client.js';
import type { ComeBack } from '@beluga/ipc/coming-back.js';
import { brandNotice, isTestNotice } from './brand.js';
import type { SoundChoice } from '@beluga/shared/notify-sound.js';
import { MESSAGE_BANNER, NOTIFICATION_TAP } from './notices.js';
import { REQUEST_NOTIFICATION, notificationActions } from '../gateway/request-actions.js';
import { version } from '../../src-tauri/tauri.conf.json';
import { untag } from '@beluga/machines/attention.js';
import { mayReload } from '../plugins/may-reload.js';
import { machineSocketUrl } from '../machines/pane-model.js';
import { webSocket } from './web-socket.js';
import { t } from '../i18n/index.js';
import { setComputerPlatform } from './os-words.js';
import { inPhoneApp, tellApp } from './phone-app.js';
import { webApp } from '@beluga/shared/web-app.js';
import { keyPlatform } from './shortcuts-model.js';

/** Running inside the Tauri shell (otherwise: a browser, while developing). */
export const inApp = (): boolean => '__TAURI_INTERNALS__' in globalThis;

/** The app on Windows: no menu bar or title bar of its own, the app draws them. */
export const windowsApp = (): boolean => inApp() && keyPlatform() === 'windows';

export interface Endpoint {
  readonly url: string;
  readonly token: string;
}

/** The data block the web port puts in the page it serves (src/daemon/web-page.ts). */
const servedPage = (): boolean => typeof document !== 'undefined' && document.getElementById('beluga-web') !== null;
const pageData = (): { readonly platform?: string; readonly version?: string; readonly kept?: boolean; readonly published?: boolean } => JSON.parse((typeof document === 'undefined' ? undefined : document.getElementById('beluga-web')?.textContent) ?? '{}') as { platform?: string; version?: string; kept?: boolean; published?: boolean };
/** The Beluga version this page's code came with, when the web port served it. */
const pageVersion = pageData().version;
/** The installed web app's worker opened this page with no answer from the computer (public/sw.js). */
const kept = pageData().kept === true;
export const keptPage = (): boolean => kept;
/** This page is the published one, at the start page's address (docs/web.md): code comes from there alone, so no plugin's mod runs in it. */
const published = pageData().published === true;
export const publishedPage = (): boolean => published;
export const servedVersion = (): string | undefined => pageVersion;
let served = servedPage();
if (served) {
  document.documentElement.dataset.web = 'true';
  const { platform } = pageData();
  if (platform === 'mac' || platform === 'windows' || platform === 'linux') setComputerPlatform(platform);
}
/**
 * This page came from the daemon's web port (`beluga web`): a browser, maybe on another computer.
 * Its stand-ins for the app's native bits (docs/web.md): a folder picker over the server's
 * folders, uploads for what you drop or pick, downloads for what you save or show.
 */
export const webServed = (): boolean => served;
/** The app's folder picker, or the browser's stand-in for it. */
export const canPickFolders = (): boolean => inApp() || served;

/** What a browser's hello carries where the token goes: the web port lets it in by its session, never a token. */
export const WEB_HELLO_TOKEN = 'browser-session-cookie';

/** The socket of the page's own origin (the daemon's web port, src/daemon/web.ts). */
export const webSocketUrl = (loc: Pick<Location, 'protocol' | 'host'>): string => `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws`;

let askAgain = false;
/**
 * Where the daemon is: the app's own sidecar (asked through Tauri), the daemon's web port that
 * served this page (`beluga web`: same origin, its session cookie), or the dev server's bridge.
 */
export async function endpoint(): Promise<Endpoint> {
  if (inApp()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<Endpoint>('daemon_endpoint');
  }
  // Served by the web port: the first time round its page says so itself, with no round trip to ask. After a drop it asks, to hear whether it's still let in.
  if (served && !askAgain) {
    askAgain = true;
    return { url: webSocketUrl(location), token: WEB_HELLO_TOKEN };
  }
  const res = await fetch('/__beluga/endpoint', { cache: 'no-store' });
  const body = (await res.json()) as Partial<Endpoint> & { error?: string; web?: boolean; signedOut?: boolean };
  // This browser was revoked (or never let in): the page itself becomes the Ask for a link page.
  if (res.status === 401 && body.signedOut) {
    location.reload();
    throw new Error('This browser is signed out of Beluga');
  }
  if (!res.ok || body.error) throw new Error(body.error ?? 'Beluga is not running');
  if (body.web) {
    served = true;
    document.documentElement.dataset.web = 'true';
    return { url: webSocketUrl(location), token: WEB_HELLO_TOKEN };
  }
  // Another address is the development server's word alone: a page that is served anywhere else talks to who served it.
  if (served || !(import.meta.env?.DEV || ['localhost', '127.0.0.1'].includes(location.hostname)) || !body.url || !body.token) throw new Error('Beluga is not running');
  return { url: body.url, token: body.token };
}

/** What only this window can do for Beluga: its clipboard, notifications, links and text size. */
export function capabilities(setZoom: (dir: 'in' | 'out' | 'reset') => { ok: boolean; message: string }): Capabilities {
  return {
    copyText: async (text: string) => {
      if (inApp()) {
        const { writeText } = await import('@tauri-apps/plugin-clipboard-manager');
        await writeText(text);
      } else if (inPhoneApp()) tellApp({ t: 'copy', text });
      else await navigator.clipboard.writeText(text);
    },
    // Clicking one comes back as a tap (the app shell's "notification-tap" event, or NOTIFICATION_TAP here).
    notify: async (raw: { title: string; body: string; sound: boolean; tone?: SoundChoice; volume?: number; channel?: string; approval?: string; task?: string; popup?: boolean; banner?: boolean }) => {
      const n = brandNotice(raw);
      // A friend's message while you're in Beluga: a banner in the window (network/MessageBanner.tsx), and its ding.
      if (raw.banner) {
        document.dispatchEvent(new CustomEvent(MESSAGE_BANNER, { detail: { title: n.title, body: n.body, channel: n.channel } }));
        const { playSound } = await import('./sounds/player.js');
        const { DEFAULT_SOUND, DEFAULT_VOLUME, NO_SOUND } = await import('@beluga/shared/notify-sound.js');
        void playSound(n.tone ?? (n.sound ? DEFAULT_SOUND : NO_SOUND), n.volume ?? DEFAULT_VOLUME).catch(() => undefined);
        return;
      }
      // The test's sound is the window's own, so you hear it whatever macOS does with the banner.
      const test = isTestNotice(n);
      const { notificationSound, playTestSound } = await import('./sounds/native.js');
      if (test) playTestSound(n);
      // A friend's request, or (with on-screen popups on) only what Claude needs from you: the
      // floating pop-up shows it (gateway/popup-bridge.ts) instead of a banner, so only its sound here.
      // Another computer's (its tag says so) isn't in this one's pop-up: that one gets the banner.
      if (inApp() && !untag(n.approval).machine && ((n.approval && n.task) || raw.popup)) {
        const { playSound } = await import('./sounds/player.js');
        const { DEFAULT_SOUND, DEFAULT_VOLUME, NO_SOUND } = await import('@beluga/shared/notify-sound.js');
        void playSound(n.tone ?? (n.sound ? DEFAULT_SOUND : NO_SOUND), n.volume ?? DEFAULT_VOLUME).catch(() => undefined);
        return;
      }
      if (inApp()) {
        // No permission check here: the plugin answers "granted" on every Mac whatever System
        // Settings says. Settings › Notifications asks macOS itself (lib/sounds/access.ts).
        const { sendNotification } = await import('@tauri-apps/plugin-notification');
        // A real sound name ("default" isn't one on macOS: it was silent). See lib/sounds/native.ts.
        const { sound, fallback }: { sound?: string; fallback?: () => void } = test ? {} : await notificationSound(n);
        // An approval on its own gets Approve / Decline (and Always for a friend's request) on the notification.
        sendNotification({ title: t(n.title), body: t(n.body), ...(sound ? { sound } : {}), ...notificationActions(n), extra: { ...(n.channel ? { channel: n.channel } : {}), ...(n.approval ? { approval: n.approval } : {}), ...(n.task ? { task: n.task } : {}) } });
        fallback?.();
        return;
      }
      if (typeof Notification === 'undefined') return;
      // Served to a browser: it's asked only when you turn notifications on (web/ThisBrowserRows.tsx), and then the computer
      // sends them itself, also with the page closed.
      if ((await webApp()?.pushState()) === 'on') return;
      if (Notification.permission === 'default' && !webApp()) await Notification.requestPermission();
      if (Notification.permission !== 'granted') return;
      const shown = new Notification(n.title, { body: n.body, silent: test || !n.sound });
      shown.onclick = () => {
        window.focus();
        if (n.approval) document.dispatchEvent(new CustomEvent(REQUEST_NOTIFICATION, { detail: { action: 'review', approval: n.approval, task: n.task } }));
        else document.dispatchEvent(new CustomEvent(NOTIFICATION_TAP, { detail: { channel: n.channel } }));
      };
    },
    openExternal: async (target: string) => {
      if (inApp()) {
        const { openUrl } = await import('@tauri-apps/plugin-opener');
        await openUrl(target);
      } else if (inPhoneApp()) tellApp({ t: 'open', url: target });
      else window.open(target, '_blank', 'noopener');
    },
    zoom: (dir: 'in' | 'out' | 'reset') => setZoom(dir),
    // "Open on your Mac" from the phone: the window comes back (unminimized, shown, focused); where to go comes as a navigate intent.
    raise: async () => {
      if (inApp()) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('focus_window');
      } else window.focus();
    },
    // A live preview your agent checks before it shows it, drawn off screen here (components/preview/draw-check.ts, loaded when asked).
    // Only the app on this Mac: a browser elsewhere (beluga web) can't reach this Mac's preview server.
    drawPreview: async (frame: unknown) => {
      if (document.documentElement.dataset.web === 'true') throw new Error('Previews draw in the Beluga app on the computer that runs them');
      return (await import('../components/preview/draw-check.js')).drawPreview(frame);
    },
    // A new version of a plugin is here: whether its pages in this window may load again now.
    mayReload: (plugin: string) => mayReload(plugin),
  };
}

/** This app's version: tauri.conf.json's, the one the updater compares with new releases. */
export const APP_VERSION: string = version;

/** How long a served browser waits for its first message, and how long the window waits for connect. */
export const WEB_WAIT_MS = 60_000;
export const connectWaitMs = (): number => (webServed() ? WEB_WAIT_MS + 5_000 : 15_000);

/** This page's own secret id (public/web-start.js makes it; a page without one makes it here). */
function screenId(): string {
  const page = globalThis as { belugaScreen?: string };
  return (page.belugaScreen ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));
}

/** The phone app says its own link to the computer is up again. */
export const LINK_UP = 'beluga:link-up';

/** How a served page comes back after its link dropped (docs/web.md, Coming back). */
const comeBack = (): ComeBack => ({
  screen: screenId(),
  again: async () => (await endpoint()).url,
  idle: () => document.hidden,
  onWake: (wake) => {
    const seen = (): void => void (document.hidden ? undefined : wake());
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    window.addEventListener('pageshow', seen);
    document.addEventListener('visibilitychange', seen);
    document.addEventListener(LINK_UP, wake);
    return () => {
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
      window.removeEventListener('pageshow', seen);
      document.removeEventListener('visibilitychange', seen);
      document.removeEventListener(LINK_UP, wake);
    };
  },
});

/** Attach to Beluga. */
export async function connect(caps: Capabilities): Promise<SocketClient> {
  const { url, token } = await endpoint();
  // A phone far away: its first message is the whole state, over a link that may be slow. Starting over would only make it longer.
  const web = webServed() ? { connect: (to: string) => webSocket(to, Object.keys(caps)), timeoutMs: WEB_WAIT_MS, comeBack: comeBack() } : {};
  const client = await SocketClient.connect({ url, token, kind: 'mac', version: APP_VERSION, caps, ...web });
  // The window opens on Overview (a screen starts on the room, which is no place of its own here: BLG-871).
  client.store.dispatch({ type: 'view', view: { kind: 'overview' } });
  return client;
}

/**
 * What a computer may ask of this window (BLG-776 COMPUTER_CAPS, less): copy, open a page, read a
 * pasted image, and notify through this Mac's one bell (BLG-790: machines/pane-clients.ts wraps it).
 */
const MACHINE_CAPS = ['copyText', 'openExternal', 'readClipboardImage', 'notify'] as const;

/**
 * Attach to one of your computers (BLG-784): this Mac's daemon pipes the screen there over
 * /machine/<id>, with this daemon's own token (never sent on). Not from a browser on the web port.
 */
export async function connectMachine(id: string, caps: Capabilities): Promise<SocketClient> {
  const { url, token } = await endpoint();
  if (webServed()) throw new Error('Your computers open in the Beluga app');
  const allowed: Capabilities = Object.fromEntries(MACHINE_CAPS.flatMap((k) => (caps[k] ? [[k, caps[k]]] : [])));
  return SocketClient.connect({ url: machineSocketUrl(url, id), token, kind: 'mac', version: APP_VERSION, caps: allowed, timeoutMs: 20_000 });
}
