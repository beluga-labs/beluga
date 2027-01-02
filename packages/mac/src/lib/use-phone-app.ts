import { useEffect } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { macViewFor } from '@beluga/companion/open-on-mac.js';
import { GO, type GoTo, takeGo } from '@beluga/shared/web-app.js';
import type { Actions } from './actions.js';
import { webServed } from './boot.js';
import { inPhoneApp, onApp, tellApp, tick } from './phone-app.js';

/** The page's own background, for the phone's bars around it. */
function look(): void {
  const root = document.documentElement;
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (bg) tellApp({ t: 'look', bg, dark: root.dataset.theme === 'dark' });
}

/** In a browser: what Companion beside it (packages/companion/lib/full.web.ts), a notification or the icon's shortcut opened it for, now and while it's up. */
function inBrowser(go: (to: GoTo) => void): (() => void) | undefined {
  if (!webServed()) return undefined;
  const take = (): void => {
    const to = takeGo();
    if (to) go(to);
  };
  take();
  document.addEventListener(GO, take);
  return () => document.removeEventListener(GO, take);
}

/** What a phone lets you feel: something turned on or off, one of several picked, a message sent. */
const FELT = '[role="switch"],[role="checkbox"],[role="radio"],[role="menuitemcheckbox"],[role="menuitemradio"],[aria-label="Send"]';
const feel = (e: MouseEvent): void => {
  const pressed = e.target instanceof Element ? e.target.closest(FELT) : null;
  if (pressed && !pressed.matches('[disabled],[aria-disabled="true"]')) tick();
};

/** In the phone app (lib/phone-app.ts): say it's drawn, and follow where a notification leads. Mounted once (App). */
export function usePhoneApp(client: SocketClient, actions: Actions): void {
  useEffect(() => {
    const go = (to: GoTo): void => {
      if (to.do === 'new') return actions.run({ type: 'view', view: { kind: 'draft', projectId: 'chats', back: { kind: 'overview' } } });
      const view = macViewFor(client.store.getState(), { ...(to.topic ? { topic: to.topic } : {}), ...(to.need ? { need: to.need } : {}) });
      if (view) actions.run({ type: 'view', view });
    };
    if (!inPhoneApp()) return inBrowser(go);
    look();
    const watch = new MutationObserver(look);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });
    document.addEventListener('click', feel, true);
    // After the frame it's in, so what the app uncovers is there.
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => tellApp({ t: 'ready' })));
    const off = onApp((m) => {
      if (m.t === 'go') go(m);
    });
    return () => {
      watch.disconnect();
      document.removeEventListener('click', feel, true);
      cancelAnimationFrame(frame);
      off();
    };
  }, [client, actions]);
}
