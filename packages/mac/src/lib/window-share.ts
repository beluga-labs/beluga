import { useEffect } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { windowSeed } from '@beluga/shared/window-seed.js';
import { inApp } from './boot.js';
import { subscribePrefs } from './prefs.js';

/** How long after a change it goes out: a slider dragged sends once. */
const SETTLE_MS = 1500;

/**
 * The app's window tells the daemon its look and its lists' choices, and that the welcome is done, so a browser
 * opened through a link shows the same Beluga (docs/web.md). Only the app on this computer, never a browser.
 * The preferences say when they change; the few other keys are read again when the window is left.
 */
export function useShareWindow(client: SocketClient, welcomeOpen: boolean): void {
  useEffect(() => {
    if (!inApp()) return;
    let last = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = (): void => {
      timer = undefined;
      const seed = windowSeed((key) => localStorage.getItem(key));
      const text = JSON.stringify(seed);
      if (text === last) return;
      last = text;
      // Not told (Beluga restarted just now): the next change, or the next start, sends it.
      client.quietly('web.window', seed).catch(() => void (last = ''));
    };
    const soon = (): void => {
      timer ??= setTimeout(send, SETTLE_MS);
    };
    soon();
    const off = subscribePrefs(soon);
    window.addEventListener('blur', soon);
    return () => {
      off();
      window.removeEventListener('blur', soon);
      clearTimeout(timer);
    };
  }, [client, welcomeOpen]);
}
