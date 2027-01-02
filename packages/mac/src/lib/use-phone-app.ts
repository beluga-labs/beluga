import { useEffect } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { macViewFor } from '@beluga/companion/open-on-mac.js';
import type { Actions } from './actions.js';
import { companionBeside, inPhoneApp, onApp, tellApp } from './phone-app.js';

/** The page's own background, for the phone's bars around it. */
function look(): void {
  const root = document.documentElement;
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (bg) tellApp({ t: 'look', bg, dark: root.dataset.theme === 'dark' });
}

/** In a browser, Companion beside it leaves what it was opened for (packages/companion/lib/full.web.ts). */
function fromCompanion(go: (to: { readonly topic?: string; readonly need?: string }) => void): void {
  const left = sessionStorage.getItem('beluga.go');
  if (!left || !companionBeside()) return;
  sessionStorage.removeItem('beluga.go');
  try {
    go(JSON.parse(left) as { topic?: string; need?: string });
  } catch {
    // Not ours.
  }
}

/** In the phone app (lib/phone-app.ts): say it's drawn, and follow where a notification leads. Mounted once (App). */
export function usePhoneApp(client: SocketClient, actions: Actions): void {
  useEffect(() => {
    const go = (to: { readonly topic?: string; readonly need?: string }): void => {
      const view = macViewFor(client.store.getState(), { ...(to.topic ? { topic: to.topic } : {}), ...(to.need ? { need: to.need } : {}) });
      if (view) actions.run({ type: 'view', view });
    };
    if (!inPhoneApp()) return fromCompanion(go);
    look();
    const watch = new MutationObserver(look);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });
    // After the frame it's in, so what the app uncovers is there.
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => tellApp({ t: 'ready' })));
    const off = onApp((m) => {
      if (m.t === 'go') go(m);
    });
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      off();
    };
  }, [client, actions]);
}
