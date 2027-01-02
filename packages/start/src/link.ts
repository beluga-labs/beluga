import type { Link as Connection, LinkPhase } from '../../mac/src/direct/link.js';
import { Link } from '../../mac/src/direct/link.js';
import { type Answer, type Ask, ask } from '../../mac/src/direct/http.js';
import { serveWorker, takeSockets } from '../../mac/src/direct/serve.js';
import { withdrawn } from './files.js';
import { askDoor, askHand, askPage, askWords } from './door.js';
import { type Home, changeHome, currentHome, forgetHome, homeOf, onSwitch, say } from './store.js';

/**
 * /link.js in Beluga's published page: the connection to this phone's computer, for everything the page and the worker
 * ask (docs/web.md, "The start page"). As packages/mac/src/direct/main.ts is for a page that came from the computer; here
 * the computer's page is never used, only its data.
 */

// Without what its worker puts in it, this isn't Beluga's page: nothing after this runs.
const given = ((): { published?: boolean; home?: string } => {
  try {
    return JSON.parse(document.getElementById('beluga-web')?.textContent ?? '{}') as object;
  } catch {
    return {};
  }
})();
if (given.published !== true) {
  globalThis.stop();
  document.documentElement.replaceChildren();
  location.replace('/');
  throw new Error('Not Beluga’s page');
}

// An iPhone's icon has its code in the address (`icon` below): it's not for this page.
if (/^#hand=/.test(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);

let phase: LinkPhase = { state: 'looking' };
const tell = (next: LinkPhase): void => {
  phase = next;
  document.dispatchEvent(new CustomEvent('beluga:direct', { detail: next }));
  // What waits for the computer tries again now (src/ipc/coming-back.ts onWake).
  if (next.state === 'on') document.dispatchEvent(new Event('beluga:link-up'));
};
/** The start page takes over: it asks for the password, gets a newer Beluga, or says what's wrong. */
const atStart = async (home: Home): Promise<void> => {
  if (home.page) await changeHome(home.id, { page: { ...home.page, until: 0 } });
  location.replace('/');
};

/** Signed out here, or `removed` on the computer: nothing of it stays. */
async function forget(home: Home, removed = true): Promise<void> {
  // Said once, by the start page.
  if (removed) await say('removed', home.name);
  await forgetHome(home.id);
  location.replace('/');
}

const home = (async (): Promise<Home> => {
  // The one this page was made for, whatever was opened since.
  const there = (given.home && (await currentHome())?.id === given.home && (await homeOf(given.home))) || undefined;
  if (there) return there;
  location.replace('/');
  return new Promise<never>(() => undefined);
})();
const link: Promise<Connection> = home.then((h) => new Link(h.link, tell, () => void forget(h), (kept) => changeHome(h.id, { link: kept })));

async function over(a: Ask, ms?: number): Promise<Answer> {
  const streams = await (await link).open(ms);
  const answer = await ask(await streams.ask(), a);
  // Signed out here (POST /sign-out), and nothing else, empties this phone.
  if (a.method === 'POST' && a.path === '/sign-out' && answer.status === 200) void home.then((h) => forget(h, false));
  return answer;
}

/** How this phone stands there, and the newest data: for this page if it came with older code, and for the next start. */
async function refresh(): Promise<void> {
  const [h, l] = [await home, await link];
  const door = await askDoor(l);
  if (!door) return atStart(h);
  if (door.state === 'out') return forget(h);
  const page = door.state === 'open' ? await askPage(l) : undefined;
  if (!page) return atStart(h);
  await changeHome(h.id, { name: door.name, page });
  // Another Beluga runs there now: its code comes first.
  if (page.build !== h.page?.build) return location.reload();
  if (await withdrawn(page.build)) return atStart(h);
  const words = await askWords(l);
  if (words) l.learned(words);
}

/**
 * An iPhone's app on the Home Screen starts with an empty storage: its icon is made with a code of its own, good once,
 * in the address and in the manifest. Kept after the #, which no site is told.
 */
/** From the last time its steps showed. */
const ICON_STAYS_MS = 10 * 60_000;
let made: Promise<void> | undefined;
let leaves: ReturnType<typeof setTimeout> | undefined;
function icon(): void {
  clearTimeout(leaves);
  made ??= makeIcon().catch(() => void (made = undefined));
  leaves = setTimeout(() => {
    made = undefined;
    document.querySelector('link[rel="manifest"]')?.setAttribute('href', '/manifest.webmanifest');
    if (/^#hand=/.test(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);
  }, ICON_STAYS_MS);
}
async function makeIcon(): Promise<void> {
  const iPhone = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!iPhone || (navigator as { standalone?: boolean }).standalone === true) return;
  const code = await askHand(await link);
  if (!code || !/^[A-Za-z0-9_-]{44}$/.test(code)) return;
  const plain = (await (await fetch('/manifest.webmanifest')).json()) as { icons?: { src: string }[] };
  const at = (u: string): string => new URL(u, location.origin).href;
  const own = { ...plain, id: at('/'), scope: at('/'), start_url: at(`/#hand=${code}`), icons: (plain.icons ?? []).map((i) => ({ ...i, src: at(i.src) })) };
  for (const old of document.querySelectorAll('link[rel="manifest"]')) old.remove();
  document.head.append(Object.assign(document.createElement('link'), { rel: 'manifest', href: `data:application/manifest+json,${encodeURIComponent(JSON.stringify(own))}` }));
  history.replaceState(history.state, '', `${location.pathname}#hand=${code}`);
}

/** An address for plugins' frames (packages/mac/src/plugins/served.ts): they can't come over this connection. */
async function frames(): Promise<{ base: string; ticket: string } | undefined> {
  const res = await over({ method: 'POST', path: '/__beluga/direct/frames', headers: [['content-type', 'application/json']], body: new Blob(['{}']) }, 60_000);
  if (res.status !== 200) return undefined;
  const { base, ticket } = (await new Response(res.body).json()) as { base: string; ticket: string };
  return /^https:\/\/[\w-]+\.trycloudflare\.com$/.test(base) ? { base, ticket: String(ticket) } : undefined;
}

Object.assign(globalThis, {
  belugaLink: {
    frames,
    icon,
    get phase(): LinkPhase {
      return phase;
    },
    direct: true,
  },
});

serveWorker(over, () => phase.state === 'on', given.home);
// Another computer was opened in another tab: this page's part is over, and nothing of it is written any more.
onSwitch((id) => {
  if (id === given.home) return;
  void link.then((l) => l.stop());
  location.replace('/');
});
takeSockets(() => link);
void (async () => {
  for (let wait = 1_000; ; wait = Math.min(wait * 2, 60_000)) {
    try {
      return await refresh();
    } catch {
      await new Promise((r) => setTimeout(r, wait));
    }
  }
})();
