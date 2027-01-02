import { useEffect } from 'react';
import { webServed } from './boot.js';

/** Often enough for a lock hours away, seldom enough to cost nothing. */
const SAY_EVERY_MS = 5 * 60_000;
const SIGNS = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;

/**
 * A browser let in through a link locks after a while with nobody at it (docs/security.md, Web access). A tab asks the
 * daemon for things all by itself, so this is how it hears that a person is there: a touch or a key, said at most every
 * few minutes.
 */
export function useWebActive(): void {
  useEffect(() => {
    if (!webServed()) return;
    // Opening the page counted already.
    let said = Date.now();
    const touched = (): void => {
      if (Date.now() - said < SAY_EVERY_MS) return;
      said = Date.now();
      // It locked meanwhile: the page comes back at the door. Not heard (offline): the next touch says it again.
      fetch('/active', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).then(
        (res) => (res.status === 401 ? location.reload() : undefined),
        () => void (said = 0),
      );
    };
    for (const sign of SIGNS) window.addEventListener(sign, touched, { passive: true, capture: true });
    return () => {
      for (const sign of SIGNS) window.removeEventListener(sign, touched, { capture: true });
    };
  }, []);
}
