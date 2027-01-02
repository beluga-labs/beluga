/**
 * Beluga installed from a browser (docs/web.md, Installing it): what packages/mac/public/web-app.js does for the whole
 * Beluga's page and for Companion's, and the words both say about it. Browser-safe, no imports.
 */

/**
 * How this browser adds Beluga to the Home Screen. `prompt`: it asks by itself. `iphone`: Safari's (or Chrome's) Share
 * menu. `inside`: a page inside another app, which can't. `menu`: the browser's own menu.
 */
export type InstallWay = 'prompt' | 'iphone' | 'inside' | 'menu';
/** `needs-install`: an iPhone notifies only for an app on its Home Screen. */
export type PushState = 'on' | 'off' | 'blocked' | 'needs-install' | 'none';

export interface WebApp {
  /** It runs as an app, from the Home Screen or the Dock. */
  readonly standalone: boolean;
  /** It was just let in by a code from Connect a Phone: it's led on to its Home Screen now. */
  readonly connecting: boolean;
  /** This address changes (a Cloudflare quick tunnel's), and an icon made on it would stop working. */
  readonly moves: boolean;
  way(): InstallWay;
  /** Ask the browser to add it (`prompt` only) → whether you said yes. */
  install(): Promise<boolean>;
  pushState(): Promise<PushState>;
  /** Only from a tap: the browser asks you. `prefs`: what this phone wants to hear of (shared/notice-prefs.ts). */
  pushOn(prefs?: object): Promise<PushState>;
  pushOff(): Promise<void>;
  /** The switches changed. */
  pushPrefs(prefs: object): void;
  /** What to offer now, if anything: once each, and not on a first visit. */
  suggest(): Promise<'install' | 'notify' | undefined>;
  /** Offered: never by itself again. */
  offered(what: 'install' | 'notify'): void;
  /** How many things need you, on the icon. */
  badge(count: number): void;
}

/** Undefined in the desktop app, in the phone app, and on a development server. */
export const webApp = (): WebApp | undefined => (globalThis as { belugaApp?: WebApp }).belugaApp;
/**
 * The steps to the Home Screen show. An iPhone's icon starts with nothing, so at the start page (docs/web.md) it's made
 * with a code of its own, good once and for an hour: only from here on, and for as long as somebody may be at it.
 */
export const installShows = (): void => (globalThis as { belugaLink?: { icon?: () => void } }).belugaLink?.icon?.();
/** The page heard that it can be installed now, or was. */
export const INSTALL_CHANGED = 'beluga:install';
/** A notification was tapped while the page was there: `takeGo` has where to. */
export const GO = 'beluga:go';

export interface GoTo {
  readonly topic?: string;
  readonly need?: string;
  /** The icon's own shortcut: a new chat. */
  readonly do?: 'new';
}
/** What the page was opened for, once. */
export function takeGo(): GoTo | undefined {
  try {
    const left = sessionStorage.getItem('beluga.go');
    sessionStorage.removeItem('beluga.go');
    return left ? (JSON.parse(left) as GoTo) : undefined;
  } catch {
    return undefined;
  }
}

/** A step, and the sign to look for in the browser. */
export interface InstallStep {
  readonly sign: 'share' | 'add' | 'done' | 'menu' | 'link';
  readonly text: string;
}
export const INSTALL_STEPS: Readonly<Record<Exclude<InstallWay, 'prompt'>, readonly InstallStep[]>> = {
  iphone: [
    { sign: 'share', text: 'Tap Share in the browser’s bar. On a newer iPhone it’s behind •••.' },
    { sign: 'add', text: 'Scroll down and tap Add to Home Screen.' },
    { sign: 'done', text: 'Tap Add, then open Beluga from your Home Screen.' },
  ],
  inside: [
    { sign: 'link', text: 'This page is open inside another app, which can’t add it.' },
    { sign: 'share', text: 'On your computer, choose Connect a Phone again and scan its code with the phone’s camera.' },
  ],
  menu: [
    { sign: 'menu', text: 'Open the browser’s menu.' },
    { sign: 'add', text: 'Tap Install or Add to Home screen.' },
  ],
};
/** What to look for, drawn as the phone draws it: paths in a 24 by 24 box, stroked. */
export const INSTALL_SIGNS: Readonly<Record<InstallStep['sign'], string>> = {
  share: 'M8.5 9.5H7a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 17 9.5h-1.5M12 15V3.5M8.5 6.8 12 3.5l3.5 3.3',
  add: 'M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM12 8.5v7M8.5 12h7',
  done: 'M5.5 12.5l4.2 4.2L18.5 8',
  menu: 'M12 5.5v.01M12 12v.01M12 18.5v.01',
  link: 'M10 14a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7L11.5 6.8M14 10a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7l1.1-1.1',
};
export const INSTALL_TITLE = 'Add Beluga to your Home Screen';
export const INSTALL_WHY = 'It opens like an app, at once, and tells you when something needs you.';
export const MOVES_TITLE = 'This address won’t last';
export const MOVES_WHY = 'It changes when your computer restarts the link, and the icon would stop working. On your computer, choose “Public, steady address” in Settings › Advanced › Web access, then open its link here.';
/** Connect a Phone, on the phone itself: once the icon is there. */
export const ADDED_TITLE = 'Beluga is on your Home Screen';
export const ADDED_WHY = 'Open it from there from now on. You can close this page.';
/** The three steps of connecting a phone, as its own pages show them (daemon/web-door-page.ts). */
export const CONNECT_LINE = ['Open', 'Password', 'Home Screen'] as const;
export const NOTIFY_TITLE = 'Hear when something needs you';
export const NOTIFY_WHY = 'A question, an approval, a finished task: also with Beluga closed.';
/** What only the phone app does, in a line. */
export const APP_ONLY = 'Widgets, your computer using this phone and a direct link are only in the Android app.';
export const APP_URL = 'https://github.com/beluga-labs/beluga/releases/latest';
