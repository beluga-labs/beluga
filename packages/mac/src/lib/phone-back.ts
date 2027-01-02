import { useEffect, useRef } from 'react';
import { inApp } from './boot.js';
import { navBack } from './nav.js';
import { inPhoneApp, onApp, tellApp } from './phone-app.js';

/**
 * A phone's own Back (Android's button or edge swipe, Safari's swipe) goes back inside Beluga first: it closes the
 * menu or sheet on top, then the panel or the drawer, then goes to the page before. Only with nothing left to go back
 * to does it leave, as on any site. Without this, Back left Beluga from wherever you were.
 *
 * The page keeps one step of the browser's history to itself (GUARD): Back takes it, we do our step and put it back.
 */

const GUARD = 'beluga-page';
const ON_TOP = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"], [data-radix-popper-content-wrapper]';

/** Close what floats on top, as Escape does; false when nothing does. */
function closeOnTop(): boolean {
  if (!document.querySelector(ON_TOP)) return false;
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  return true;
}

/** `closePart`: closes the panel or the drawer when one is open; false when none is. */
export function usePhoneBack(closePart: () => boolean): void {
  const close = useRef(closePart);
  close.current = closePart;
  useEffect(() => {
    if (inApp()) return;
    // In the phone app its Back comes here by name, and with nothing left to go back to it's Companion's again.
    if (inPhoneApp()) return onApp((m) => void (m.t === 'back' && !(closeOnTop() || close.current() || navBack()) && tellApp({ t: 'companion' })));
    const arm = (): void => history.pushState({ beluga: GUARD }, '');
    if ((history.state as { beluga?: string } | null)?.beluga !== GUARD) arm();
    const onPop = (): void => {
      if ((history.state as { beluga?: string } | null)?.beluga === GUARD) return;
      if (closeOnTop() || close.current() || navBack()) return arm();
      // Nothing to go back to here: this Back is the browser's.
      history.back();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
}
