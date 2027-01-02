/// <reference lib="webworker" />
import { publishedCsp } from '@beluga/shared/app-csp.js';
import { cleanSeed } from '@beluga/shared/window-seed.js';
import { asData, mayBe } from './data.js';
import { type Files, type SiteFile, buildsHere, file, filesOf, isReady } from './files.js';
import { type Home, changeHome, currentHome, say, word } from './store.js';

/**
 * The start page's worker, and its rule: **code comes only from this site, and a computer only ever sends data**
 * (docs/security.md, "The start page"). Every request of Beluga's page comes here. What Beluga's published code consists
 * of is served from this phone, or from this site. The rest goes to the page, which has the connection to the computer;
 * what comes back can be a picture, a text or a file, and never runs, is never a style, and never opens as a page.
 */
declare const self: ServiceWorkerGlobalScope;

const SITE = 'beluga-site';
/** The start page itself, for a phone with no signal. */
const START = '/';
const OWN = /^\/(?:start-[0-9a-f]{16}\.(?:js|css)|link\.js|manifest\.webmanifest|og\.png|icons\/[\w-]+\.png|pictures\/[\w-]+\.webp)$/;
const SITE_WAIT_MS = 2_500;

const pageOf = (path: string): '/' | '/companion/' | undefined =>
  path === '/' || path === '/index.html' ? '/' : path.startsWith('/companion/') && !path.startsWith('/companion/media/') && !/\.[a-z0-9]{1,8}$/i.test(path) ? '/companion/' : undefined;

self.addEventListener('install', (e) => {
  void self.skipWaiting();
  e.waitUntil(keepStart(fromSite(START)).catch(() => undefined));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // `?own`: this page's own code asks its site itself (files.ts).
  if (url.origin !== location.origin || (url.search === '?own' && e.request.mode !== 'navigate' && e.request.destination === '')) return;
  e.respondWith(answer(e, url).catch((err: unknown) => (e.request.mode === 'navigate' ? start() : Promise.reject(err))));
});

async function answer(e: FetchEvent, url: URL): Promise<Response> {
  const { request } = e;
  const path = url.pathname;
  const home = await currentHome();
  if (request.method === 'GET' || request.method === 'HEAD') {
    if (request.mode === 'navigate') {
      const name = pageOf(path);
      if (url.searchParams.has('c') || url.searchParams.has('computers') || !home || path === '/404.html') return start();
      if (name) return shell(home, name, url);
      // No file of Beluga's is a page by its own address.
      if (OWN.test(path) || (await published(home, path))) return start();
    }
    if (OWN.test(path)) return own(path);
    const mine = await published(home, path);
    if (mine) return served(await file(mine), request);
  }
  if (!home) return Response.error();
  const kind = request.mode === 'navigate' ? 'page' : mayBe(request.destination);
  if (!kind) return Response.error();
  const { res, computer } = await viaPage(request, url, e.clientId, home.id);
  const until = Number(res.headers.get('x-beluga-until'));
  if (path === '/active' && computer === home.id && home.page) await changeHome(home.id, { page: { ...home.page, until: res.status === 401 ? 0 : until || home.page.until } });
  return asData(res, kind);
}

// ---- Beluga's published code

/** This file of Beluga's own: of the build that is open now, or, for a page still open on another, of that one. */
async function published(home: Home | undefined, path: string): Promise<SiteFile | undefined> {
  const now = home?.page?.build;
  const at = (files: Files | undefined): SiteFile | undefined => files?.get(path) ?? files?.get(decodeURI(path));
  const first = now ? at(await filesOf(now)) : undefined;
  if (first) return first;
  for (const b of await buildsHere()) {
    const f = b === now ? undefined : at(await filesOf(b));
    if (f) return f;
  }
  return undefined;
}

const rules = (points: readonly string[]): string => publishedCsp(location.host, points);

/** Media and PDFs ask for a part of a file. */
async function served(res: Response, request: Request): Promise<Response> {
  const headers = new Headers(res.headers);
  headers.set('x-content-type-options', 'nosniff');
  // A worker of Beluga's keeps to the same rules as its page.
  headers.set('content-security-policy', rules([]));
  const part = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') ?? '');
  if (!part) return new Response(request.method === 'HEAD' ? null : res.body, { headers });
  const body = await res.blob();
  const from = Number(part[1]);
  const to = Math.min(part[2] ? Number(part[2]) : body.size - 1, body.size - 1);
  headers.set('content-range', `bytes ${from}-${to}/${body.size}`);
  return new Response(body.slice(from, to + 1), { status: 206, headers });
}

/** Beluga's page as published, with this computer's data in it: at once, while it may show. Else the start page, which asks the computer. */
async function shell(home: Home, name: '/' | '/companion/', url: URL): Promise<Response> {
  const { page } = home;
  if (!page || page.until <= Date.now() || !(await isReady(page.build))) return start();
  if (name === '/' && url.searchParams.has('home') && (await word('start')) === 'companion') return Response.redirect('/companion/');
  const made = (await filesOf(page.build))?.get(name);
  if (!made) return start();
  const html = await (await file(made)).text();
  const given = page.data as Readonly<Record<string, unknown>>;
  const word_ = (k: string): string => String(given[k] ?? '').slice(0, 200);
  // Only what the page reads, each part of the kind it has to be: a computer writes this. Nothing in it can end the block.
  const data = {
    web: true,
    kept: true,
    published: true,
    direct: false,
    home: home.id,
    computer: home.name,
    token: word_('token'),
    ipc: Number(given.ipc) || 0,
    version: word_('version'),
    platform: ['mac', 'windows', 'linux'].includes(word_('platform')) ? word_('platform') : 'mac',
    ...(given.companion === true ? { companion: true } : {}),
    window: cleanSeed((given.window ?? {}) as Record<string, unknown>),
  };
  const block = `<head>\n    <script type="application/json" id="beluga-web">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`;
  return new Response(html.replace('<head>', () => block), {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin', 'content-security-policy': rules(home.link.points) },
  });
}

// ---- the start page itself

const fromSite = async (path: string): Promise<Response> => {
  const res = await fetch(`${path}?own`, { credentials: 'omit', redirect: 'error' });
  if (!res.ok) throw new TypeError(`${path}: ${res.status}`);
  return res;
};
const site = (): Promise<Cache> => caches.open(SITE);

/** The page with the files it names: kept together, so an old page never asks for a new one's. */
async function keepStart(coming: Promise<Response>): Promise<Response> {
  const html = await (await coming).text();
  const cache = await site();
  const names = [...html.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]!).filter((u) => OWN.test(u));
  await Promise.all([...names, '/link.js'].map(async (u) => (/^\/start-/.test(u) && (await cache.match(u)) ? undefined : cache.put(u, await fromSite(u)))));
  const res = new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'content-security-policy': "frame-ancestors 'none'" } });
  await cache.put(START, res.clone());
  for (const r of await cache.keys()) if (/^\/start-/.test(new URL(r.url).pathname) && !names.includes(new URL(r.url).pathname)) await cache.delete(r);
  return res;
}
/** Newest first; with no signal, or a slow one, the one kept here. */
async function start(): Promise<Response> {
  const old = await (await site()).match(START);
  const fresh = keepStart(fromSite(START));
  if (!old) return fresh;
  return Promise.race([fresh.catch(() => old), new Promise<Response>((r) => setTimeout(() => r(old), SITE_WAIT_MS))]);
}
/** Its own small files: what's here, renewed for the next time. */
async function own(path: string): Promise<Response> {
  const cache = await site();
  const hit = await cache.match(path);
  const coming = fromSite(path).then(async (res) => (await cache.put(path, res.clone()), res));
  if (!hit) return coming;
  coming.catch(() => undefined);
  return hit;
}

// ---- what goes to the computer

const windows = (): Promise<readonly WindowClient[]> => self.clients.matchAll({ type: 'window', includeUncontrolled: false });

interface Came {
  readonly res: Response;
  /** Whose answer it is. */
  readonly computer?: string;
}
/** Through the page that asks, or, for what no page asks itself (a download), through one that has the open computer's connection. */
async function viaPage(request: Request, url: URL, clientId: string, computer: string): Promise<Came> {
  const mine = clientId ? await self.clients.get(clientId) : undefined;
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.blob();
  const ask = { t: 'ask', method: request.method, path: url.pathname + url.search, headers: [...request.headers], body, ...(mine ? {} : { of: computer }) };
  for (const at of mine ? [mine] : await windows()) {
    const came = await through(at, ask, mine ? undefined : 2_000);
    if (came) return came;
  }
  throw new TypeError('No page has the connection');
}

type Word = { readonly on?: boolean; readonly other?: true; readonly computer?: string; readonly error?: string; readonly chunk?: ArrayBuffer; readonly end?: true; readonly status?: number; readonly headers?: [string, string][] };
/** `ms`: nobody there listens when nothing is heard for that long. */
function through(at: Client, ask: { readonly method: string }, ms: number | undefined): Promise<Came | undefined> {
  const { port1: port, port2 } = new MessageChannel();
  return new Promise((resolve, reject) => {
    let out: ReadableStreamDefaultController<Uint8Array> | undefined;
    let computer: string | undefined;
    const deaf = ms === undefined ? undefined : setTimeout(() => (port.close(), resolve(undefined)), ms);
    port.onmessage = ({ data }: MessageEvent<Word>) => {
      clearTimeout(deaf);
      if (data.other) return resolve(undefined);
      if ('on' in data) return void (computer = data.computer);
      if (data.error !== undefined) return out ? out.error(new TypeError(data.error)) : reject(new TypeError(data.error));
      if (data.chunk) return void out?.enqueue(new Uint8Array(data.chunk));
      if (data.end) return out?.close();
      const { status = 502, headers = [] } = data;
      let n = 0;
      const none = status === 204 || status === 304 || ask.method === 'HEAD';
      const stream = new ReadableStream<Uint8Array>({ start: (c) => void (out = c), pull: () => void port.postMessage(n++), cancel: () => port.postMessage('stop') }, new ByteLengthQueuingStrategy({ highWaterMark: 1024 * 1024 }));
      resolve({ res: new Response(none ? null : stream, { status: status >= 200 && status <= 599 ? status : 502, headers }), ...(computer ? { computer } : {}) });
    };
    at.postMessage(ask, [port2]);
  });
}

// ---- what the page says (packages/mac/public/web-app.js, and link.ts)

self.addEventListener('message', (e) => {
  const data = e.data as { t?: string; start?: string } | undefined;
  if (data?.t === 'here' || data?.t === 'start') e.waitUntil(say('start', data.start === 'companion' ? 'companion' : undefined));
});

// ---- notifications

interface Note {
  readonly title?: string;
  readonly body?: string;
  readonly tag?: string;
  readonly badge?: number;
  readonly to?: unknown;
}
self.addEventListener('push', (e) => e.waitUntil(show((e.data?.json() ?? {}) as Note)));
async function show(n: Note): Promise<void> {
  const icon = navigator as { setAppBadge?: (n: number) => Promise<void> };
  if (typeof n.badge === 'number') await icon.setAppBadge?.(n.badge).catch(() => undefined);
  // Looking at Beluga already: it says so itself. An iPhone wants each one shown.
  if (!/iPhone|iPad|Macintosh/.test(navigator.userAgent) && (await windows()).some((c) => c.visibilityState === 'visible')) return;
  await self.registration.showNotification(n.title || 'Beluga', { body: n.body || '', ...(n.tag ? { tag: n.tag, renotify: true } : {}), icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', data: n.to ?? {} } as NotificationOptions);
}
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(open(e.notification.data));
});
async function open(to: unknown): Promise<unknown> {
  const there = [...(await windows())].sort((a, b) => Number(b.focused) - Number(a.focused))[0];
  if (there) {
    there.postMessage({ t: 'go', to });
    return there.focus();
  }
  return self.clients.openWindow(`${(await word('start')) === 'companion' ? '/companion/' : '/'}#go=${encodeURIComponent(JSON.stringify(to))}`);
}
