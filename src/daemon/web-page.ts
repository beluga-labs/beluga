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
}

export const webWindowPath = (): string => path.join(belugaHome(), 'web-window.json');

/** The page with its data as a JSON block: first in the head, so it's there before any script looks. Not a script, so the CSP lets it be. */
export function pageWith(html: string, { version, window }: WebPageData): string {
  // `<` can't be written out in it: no value ends the block early.
  const data = JSON.stringify({ web: true, token: WEB_HELLO_TOKEN, ipc: IPC_VERSION, version, platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux', window }).replaceAll('<', '\\u003c');
  return html.replace('<head>', () => `<head>\n    <script type="application/json" id="beluga-web">${data}</script>`);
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
