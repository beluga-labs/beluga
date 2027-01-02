import { asComputerPlatform } from '../computer-words';
import { kv } from '../kv';
import type { Served } from './served';
export type { Served } from './served';

/**
 * Companion in a browser (BLG-2004): the computer's own web port serves this page at /companion/, for a browser it let
 * in, and says so in the page (#beluga-web, src/daemon/web-page.ts). Its session is the pairing: there is nothing to
 * scan. Without that block (the demo on a development server) there is no computer behind the page.
 */
const found: Served | undefined = ((): Served | undefined => {
  try {
    const web = JSON.parse(document.getElementById('beluga-web')?.textContent ?? '') as { web?: unknown; companion?: unknown; platform?: unknown; version?: unknown };
    if (web.web !== true || web.companion !== true) return undefined;
    const platform = asComputerPlatform(web.platform === 'mac' ? 'macos' : web.platform);
    return { ...(platform ? { platform } : {}), ...(typeof web.version === 'string' ? { version: web.version } : {}) };
  } catch {
    return undefined;
  }
})();
export const served = (): Served | undefined => found;

/** This browser may not come in (any more): what it kept of yours goes, and the page comes back at the computer's door. */
export function backToDoor(): void {
  forgetViews();
  location.reload();
}
/** What was on the screens. What you wrote and is still to go stays for when you're let in again. */
export function forgetViews(): void {
  for (const key of ['views', 'computer-views', 'computers']) kv.remove(key);
}

export async function leaveServed(): Promise<boolean> {
  const res = await fetch('/sign-out', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
  // Let in by your Tailscale login: there is no session to end.
  if (res.status === 409) return false;
  return res.ok;
}

// ---- somebody is at the browser (as packages/mac/src/lib/web-active.ts says for the whole Beluga)

const SAY_EVERY_MS = 5 * 60_000;
if (found) {
  let said = Date.now();
  const touched = (): void => {
    if (Date.now() - said < SAY_EVERY_MS) return;
    said = Date.now();
    fetch('/active', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).then(
      (res) => (res.status === 401 ? backToDoor() : undefined),
      () => void (said = 0),
    );
  };
  for (const sign of ['pointerdown', 'keydown', 'wheel', 'touchmove']) window.addEventListener(sign, touched, { passive: true, capture: true });
}
