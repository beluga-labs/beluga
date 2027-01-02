import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { belugaHome } from '../core/home.js';
import { IPC_VERSION } from '../ipc/protocol.js';
import { type WindowSeed, cleanSeed } from '../shared/window-seed.js';
import { WEB_HELLO_TOKEN } from './web-names.js';

/**
 * The page the web port serves, with what it needs in it so nothing waits for another round trip: that it's served
 * (the page's code then asks nobody where the daemon is), what its first hello says, which system Beluga runs on (the words for its Finder), and the window's choices made in
 * the app on this computer (~/.beluga/web-window.json, 0600). packages/mac/public/web-start.js reads it.
 */

export interface WebPageData {
  readonly version: string;
  readonly window: WindowSeed;
  /** Which Beluga this is: a browser that kept something of another one at this address starts anew (web-start.js). */
  readonly home?: string;
  /** It's in the phone app (Full Beluga, BLG-2000), not a browser. */
  readonly phone?: boolean;
  /** Companion is served beside it, at /companion/ (web-companion.ts). */
  readonly companion?: boolean;
  /** What stands for this session in the address of a plugin's frames (web-plugins.ts). */
  readonly frames?: string;
  /** It comes with /link.js (src/direct): true while this browser still has to become known. */
  readonly direct?: boolean;
}

export const webWindowPath = (): string => path.join(belugaHome(), 'web-window.json');

/** What the page reads. */
export const pageData = ({ version, window, home, phone, companion, frames, direct }: WebPageData): object => ({ web: true, token: WEB_HELLO_TOKEN, ipc: IPC_VERSION, version, ...(home ? { home } : {}), ...(phone ? { phone: true } : {}), ...(companion ? { companion: true } : {}), ...(frames ? { frames } : {}), ...(direct ? { direct } : {}), platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux', window });

/** The page with its data as a JSON block: first in the head, so it's there before any script looks. Not a script, so the CSP lets it be. */
export function pageWith(html: string, all: WebPageData): string {
  // `<` can't be written out in it: no value ends the block early.
  const data = JSON.stringify(pageData(all)).replaceAll('<', '\\u003c');
  return html.replace('<head>', () => `<head>\n    <script type="application/json" id="beluga-web">${data}</script>${all.direct === undefined ? '' : '\n    <script src="/link.js"></script>'}`);
}

/** This Beluga's own name for a browser to know it by: random, made once, says nothing of it. */
export function webHomeId(file = path.join(belugaHome(), 'web-home')): string {
  try {
    const id = readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{16}$/.test(id)) return id;
  } catch {
    // Not made yet.
  }
  const id = randomBytes(8).toString('hex');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, id, { mode: 0o600 });
  return id;
}

/** The choices the app last sent, or none yet (or not readable). */
export function readWindow(file = webWindowPath()): WindowSeed {
  try {
    return cleanSeed(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>);
  } catch {
    return {};
  }
}

export function keepWindow(values: Readonly<Record<string, unknown>>, file = webWindowPath()): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(cleanSeed(values)), { mode: 0o600 });
  renameSync(tmp, file);
}

const WELCOME = 'beluga.onboarding.v1';

/** The welcome was finished or skipped in a browser: the next one isn't shown it. Only that mark; one that's there, and every other choice, stays as it is. */
export function keepWelcomed(how: 'finished' | 'skipped', file = webWindowPath(), now = Date.now()): void {
  const kept = readWindow(file);
  if (/"how":"(finished|skipped)"/.test(kept[WELCOME] ?? '')) return;
  keepWindow({ ...kept, [WELCOME]: JSON.stringify({ version: 'web', at: now, how }) }, file);
}
