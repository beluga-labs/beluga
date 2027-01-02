import type { PhoneView, WayStep, WayView } from './web-connect.js';

/** What connecting a phone's browser says, in the app, in a browser and in the terminal. Browser-safe. */

/** Why no way in opened: no internet, Cloudflare's tool didn't download, no address came back in time. */
export type AwayWhy = 'offline' | 'download' | 'slow' | 'busy';

export const STEP_WORDS: Readonly<Record<WayStep, string>> = {
  tool: 'Getting a small helper from Cloudflare, only this once',
  tunnel: 'Opening a secure way in',
  name: 'Waiting for its new address to work everywhere',
  serve: 'Asking Tailscale to open it',
};

const ordinal = (n: number): string => `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;

const WHY: Readonly<Record<AwayWhy, string>> = {
  offline: 'No internet here right now.',
  download: 'The helper didn’t download.',
  slow: 'Cloudflare is slow right now.',
  busy: 'Cloudflare asks us to wait: this network opened many links lately.',
};
/** After this many that didn't work, it also says the one thing you can do. */
export const STUCK_AFTER = 3;
const TO_DO: Readonly<Record<AwayWhy, string>> = {
  offline: 'Connect this computer to the internet. It goes on by itself.',
  download: 'This network may block downloads from github.com. Try another network, such as your phone’s hotspot.',
  slow: 'This network may block Cloudflare. Try another network, such as your phone’s hotspot.',
  busy: 'It can take a while. Another network, such as your phone’s hotspot, works at once.',
};

/** What went wrong, and that it tries again by itself. */
export function troubleWords({ why, tries }: NonNullable<WayView['trouble']>): { readonly said: string; readonly toDo?: string } {
  const said = why === 'offline' ? `${WHY.offline} Trying again as soon as it’s back.` : `${WHY[why]} Trying again, ${ordinal(tries + 1)} try.`;
  return { said, ...(tries >= STUCK_AFTER ? { toDo: TO_DO[why] } : {}) };
}

/** "about 20 seconds". */
export function aboutWords(ms: number): string {
  const s = ms / 1000;
  if (s < 3) return 'a moment';
  if (s < 50) return `about ${s < 12 ? Math.round(s) : Math.round(s / 5) * 5} seconds`;
  const m = Math.round(s / 30) / 2;
  return m === 1 ? 'about a minute' : `about ${m} minutes`;
}
/** "0:07". */
export const clockWords = (ms: number): string => `${Math.floor(Math.max(0, ms) / 60_000)}:${String(Math.floor((Math.max(0, ms) % 60_000) / 1000)).padStart(2, '0')}`;
export const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;

/** What to do now, with the phone by its name. */
export function phoneWords(p: PhoneView): string {
  const phone = p.os && p.os !== 'a computer' ? (p.os === 'Android' ? 'Android phone' : p.os) : 'phone';
  if (p.at === 'ready') return 'Point your phone’s camera at this code.';
  if (p.at === 'password') return p.wrong ? 'That wasn’t the password. Type it once more on the phone.' : `Your ${phone} is open. Type the password there.`;
  if (p.at === 'in') return `Your ${phone} is in. Add Beluga to its Home Screen: it shows you how.`;
  if (p.at === 'done') return p.home ? `Your ${phone} is connected. Open Beluga from its Home Screen any time.` : `Your ${phone} is connected.`;
  return '';
}
