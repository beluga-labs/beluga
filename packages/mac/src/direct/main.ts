import { newIdentity } from '@beluga/direct/seal.js';
import type { DirectWords } from '@beluga/direct/direct.js';
import { type Ask, ask } from './http.js';
import { Link, type LinkPhase } from './link.js';
import { LinkSocket } from './socket.js';
import { forgetKept, isDirect, keep, markDirect, readKept } from './store.js';

/**
 * /link.js, the first script of a browser's page (docs/web.md, "Straight to your computer"). The first time, over the
 * public link, it makes this browser known to the computer and then does nothing else. From then on the page and the code
 * are this browser's own copies, and everything the page asks goes over the connection this makes: the worker (sw.js)
 * hands the page's requests here, and `new WebSocket` to this address opens on it. Nothing in the desktop or phone app.
 */

const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined;
const tellWorker = async (m: object): Promise<void> => {
  const r = await workers?.ready;
  (workers?.controller ?? r?.active)?.postMessage(m);
};
const page = ((): { web?: boolean; phone?: boolean; direct?: boolean; boot?: boolean } => {
  try {
    return JSON.parse(document.getElementById('beluga-web')?.textContent ?? '{}') as object;
  } catch {
    return {};
  }
})();
let phase: LinkPhase = { state: 'looking' };
const say = (next: LinkPhase): void => {
  phase = next;
  document.dispatchEvent(new CustomEvent('beluga:direct', { detail: next }));
  // What waits for the computer tries again now (src/ipc/coming-back.ts onWake).
  if (next.state === 'on') document.dispatchEvent(new Event('beluga:link-up'));
};

/** This browser was removed, or signed out: nothing of Beluga stays in it. */
async function forgetAll(): Promise<void> {
  markDirect(false);
  await forgetKept();
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    // No storage here.
  }
  await tellWorker({ t: 'direct', on: false, gone: true });
  await new Promise((r) => setTimeout(r, 250));
  location.reload();
}

let link: Promise<Link> | undefined;
const theLink = (): Promise<Link> =>
  (link ??= (async () => {
    const kept = await readKept();
    if (!kept) {
      await forgetAll();
      throw new Error('Nothing kept');
    }
    return new Link(kept, say, () => void forgetAll());
  })());

async function over(a: Ask, ms?: number) {
  const streams = await (await theLink()).open(ms);
  const answer = await ask(await streams.ask(), a);
  if (answer.headers.some(([k]) => k === 'clear-site-data')) void forgetAll();
  return answer;
}

// ---- the worker asks for the page

interface Asked extends Ask {
  readonly t: 'ask';
}
function serveWorker(): void {
  workers?.addEventListener('message', (e: MessageEvent<Asked | undefined>) => {
    const port = e.ports[0];
    if (e.data?.t !== 'ask' || !port) return;
    void answerWorker(e.data, port);
  });
  workers?.startMessages();
}
async function answerWorker(a: Asked, port: MessagePort): Promise<void> {
  // Heard at once: the worker knows someone is at it, and whether the connection is there.
  port.postMessage({ on: phase.state === 'on' });
  try {
    const { status, headers, body } = await over(a);
    port.postMessage({ status, headers });
    const reader = body.getReader();
    // The worker takes each piece before the next goes: what it's for may be slow (a video).
    let taken: (() => void) | undefined;
    let stop = false;
    port.onmessage = ({ data }) => {
      if (data === 'stop') stop = true;
      taken?.();
    };
    for (let ahead = 0; ; ) {
      const { done, value } = await reader.read();
      if (done || stop) break;
      const chunk = value.byteLength === value.buffer.byteLength ? value : value.slice();
      port.postMessage({ chunk }, [chunk.buffer]);
      if (++ahead >= 8) {
        await new Promise<void>((r) => (taken = r));
        taken = undefined;
        ahead = 0;
      }
    }
    if (stop) await reader.cancel();
    port.postMessage({ end: true });
  } catch (err) {
    port.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
}

/** `new WebSocket` to this page's own address opens over the connection. */
function takeSockets(): void {
  const Native = globalThis.WebSocket;
  const mine = (url: string | URL): boolean => new URL(url, location.href).host === location.host;
  globalThis.WebSocket = new Proxy(Native, {
    construct: (target, args: [string | URL, (string | string[])?]) => (mine(args[0]) ? (new LinkSocket(String(args[0]), async () => (await (await theLink()).open()).open()) as unknown as WebSocket) : new target(...args)),
  });
}

// ---- the first time: this browser becomes known

const json = { 'content-type': 'application/json' };
async function becomeKnown(): Promise<void> {
  if (!workers || typeof RTCPeerConnection === 'undefined' || !crypto.subtle) return;
  // Before anything is promised, the page has to be this browser's own (Add to Home Screen needs it too).
  await workers.ready;
  const me = await newIdentity();
  const res = await fetch('/__beluga/direct', { method: 'POST', headers: json, credentials: 'same-origin', body: JSON.stringify({ key: me.pub }) });
  if (!res.ok) return;
  const words = (await res.json()) as DirectWords & { secret: string };
  const kept = { key: me.key, pub: me.pub, computer: words.computer, secret: words.secret, points: words.points, ice: words.ice };
  await keep(kept);
  void (navigator.storage?.persist?.() as Promise<boolean> | undefined)?.catch(() => undefined);
  // It counts once it has worked: the page kept whole, and a connection that came about by itself.
  const ready = new Promise<void>((resolve) => workers.addEventListener('message', (e: MessageEvent<{ t?: string } | undefined>) => void (e.data?.t === 'whole' && resolve())));
  workers.startMessages();
  await tellWorker({ t: 'whole?' });
  await ready;
  link = Promise.resolve(
    new Link(
      kept,
      (next) => {
        say(next);
        if (next.state === 'on' && !isDirect()) void settled();
      },
      () => void forgetAll(),
    ),
  );
}
async function settled(): Promise<void> {
  const answer = await over({ method: 'POST', path: '/__beluga/direct/kept', headers: [['content-type', 'application/json']], body: new Blob(['{}']) });
  if (answer.status !== 204) return;
  markDirect(true);
  serveWorker();
  await tellWorker({ t: 'direct', on: true });
  takeSockets();
}

// ---- every time after

/** The computer's own page now: kept for the next start, or the door, or nobody's. */
async function refresh(): Promise<void> {
  const l = await theLink();
  await l.open(10 * 60_000);
  const path = location.pathname.startsWith('/companion/') ? '/companion/' : '/';
  const answer = await over({ method: 'GET', path, headers: [['accept', 'text/html']] });
  const text = await new Response(answer.body).text();
  // This page is the door already, or the app is open and still let in: nothing to do but keep it.
  const door = answer.status === 401;
  const atDoor = !page.web && !page.boot;
  await tellWorker({ t: 'page', path, status: answer.status, headers: answer.headers, text, show: page.boot || door !== atDoor });
  const words = await over({ method: 'GET', path: '/__beluga/direct', headers: [] });
  if (words.status === 200) l.learned((await new Response(words.body).json()) as DirectWords);
}

/** An address for plugins' frames (packages/mac/src/plugins/served.ts): they can't come over this connection. */
async function frames(): Promise<{ base: string; ticket: string } | undefined> {
  const res = await over({ method: 'POST', path: '/__beluga/direct/frames', headers: [['content-type', 'application/json']], body: new Blob(['{}']) }, 60_000);
  return res.status === 200 ? ((await new Response(res.body).json()) as { base: string; ticket: string }) : undefined;
}

const belugaLink = {
  frames,
  get phase(): LinkPhase {
    return phase;
  },
  get direct(): boolean {
    return isDirect();
  },
};
Object.assign(globalThis, { belugaLink });

if (!page.phone) {
  if (isDirect() || page.boot) {
    serveWorker();
    takeSockets();
    void theLink().then(() => refresh()).catch(() => undefined);
    workers?.addEventListener('message', (e: MessageEvent<{ t?: string } | undefined>) => void (e.data?.t === 'again' && location.reload()));
  } else if (page.direct) addEventListener('load', () => void becomeKnown().catch(() => undefined), { once: true });
}
