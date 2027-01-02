// Beluga's worker for a browser (docs/web.md, Installing it). It keeps the page's code on the phone, never anything of
// yours: no state, no message, no file you opened, no door. So the app opens at once, and with no signal it still opens,
// on what the page itself last kept, until this browser would have had to give its password again. It also shows the
// notifications the computer sends (src/daemon/web-push.ts).

const CODE = 'beluga-code'; // files named by what's in them: never looked for again
const KEEP = 'beluga-keep'; // the two pages as last served, and what this worker has to remember
const UNTIL = 'x-beluga-until';
/** How long a page waits for the computer before it goes on with the one kept. */
const GRACE_MS = 1_200;

const PAGE = { full: '/', companion: '/companion/' };
const pageOf = (pathname) => (pathname === '/' || pathname === '/index.html' ? 'full' : pathname.startsWith('/companion/') && !pathname.startsWith('/companion/media/') && !/\.[a-z0-9]{1,8}$/i.test(pathname) ? 'companion' : undefined);
const isCode = (url) => /^\/(?:companion\/)?(?:assets|_expo)\/.+[-.][\w-]{8,}\.[a-z0-9]+$/.test(url.pathname) || (url.searchParams.has('v') && /^\/[\w-]+\.(?:js|css)$/.test(url.pathname));

// Straight to the computer (docs/web.md): this browser was let in over a public link and may have outlived its address.
// Then nothing here goes to the network: the page is the kept one, and what it asks goes to the page itself, which is
// connected to the computer (src/direct/main.ts). In a cache of its own, as `forget` empties the others.
const DIRECT = 'direct-beluga';
let straight;
const isStraight = async () => (straight ??= Boolean(await (await caches.open(DIRECT)).match('/__direct/on')));
const LINK = '/link.js';

const kept = async (name) => (await caches.open(KEEP)).match(`/__kept/${name}`);
const keep = async (name, response) => (await caches.open(KEEP)).put(`/__kept/${name}`, response);

addEventListener('install', () => skipWaiting());
addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      await registration.navigationPreload?.enable();
      await clients.claim();
    })(),
  ),
);

addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (straight !== false) return e.respondWith(isStraight().then((yes) => (yes ? direct(e, url) : usual(e, url))));
  const answer = usual(e, url, true);
  if (answer) e.respondWith(answer);
});

/** By its address, as any page. `may`: undefined leaves it to the browser. */
function usual(e, url, may = false) {
  const { request } = e;
  const go = () => (may ? undefined : Promise.resolve(e.preloadResponse).then((early) => early ?? fetch(request)));
  if (request.method === 'POST') return url.pathname === '/active' ? active(request) : go();
  if (request.method !== 'GET') return go();
  if (url.pathname === '/__beluga/gone.js') return Promise.resolve(new Response('location.reload()', { headers: { 'content-type': 'text/javascript' } }));
  if (isCode(url) && !request.headers.has('range')) return code(request, url);
  const name = request.mode === 'navigate' ? pageOf(url.pathname) : undefined;
  return name ? page(e, name, url) : go();
}

// ---- straight to the computer

const removed = async () => (await (await (await caches.open(DIRECT)).match('/__direct/on'))?.text()) === 'gone';

async function direct(e, url) {
  const { request } = e;
  if (await removed()) {
    // Connected anew at this same address: it's a browser like any other again.
    const res = await fetch(request).catch(() => undefined);
    if (res && (res.ok || res.status === 401) && res.headers.get('x-content-type-options') === 'nosniff') {
      if (url.pathname === '/join') await setStraight({ on: false });
      return res;
    }
    return request.mode === 'navigate' ? boot() : Response.error();
  }
  if (url.pathname === LINK) return (await (await caches.open(DIRECT)).match(LINK)) ?? fetch(request);
  if (url.pathname === '/__beluga/gone.js') return new Response('location.reload()', { headers: { 'content-type': 'text/javascript' } });
  const name = request.mode === 'navigate' && request.method === 'GET' ? pageOf(url.pathname) : undefined;
  if (name) return straightPage(name, url);
  if (isCode(url) && !request.headers.has('range')) {
    const cache = await caches.open(CODE);
    const hit = await cache.match(url.pathname + url.search);
    if (hit) return hit;
    const res = await viaPage(request, url, e.clientId);
    if (res.ok) e.waitUntil(cache.put(url.pathname + url.search, res.clone()).catch(() => undefined));
    return res;
  }
  // Pictures of the app itself, for a page with no connection yet.
  if (/^\/icons\//.test(url.pathname)) {
    const hit = await (await caches.open(DIRECT)).match(url.pathname);
    if (hit) return hit;
  }
  if (request.method === 'POST' && url.pathname === '/active') return active(request, () => viaPage(request, url, e.clientId));
  return viaPage(request, url, e.clientId);
}

/** The page to open on, at once: one the connection just brought, the kept one while it may show, or the one that connects first. */
async function straightPage(name, url) {
  const start = name === 'full' && url.searchParams.has('home') ? await (await kept('start'))?.text() : undefined;
  if (start === 'companion') return Response.redirect('/companion/');
  const cache = await caches.open(DIRECT);
  const fresh = await cache.match(`/__direct/fresh/${name}`);
  if (fresh) {
    await cache.delete(`/__direct/fresh/${name}`);
    if (Date.now() - Number(fresh.headers.get('x-beluga-at')) < 60_000) return fresh;
  }
  const old = await kept(name);
  if (old && Number(old.headers.get(UNTIL)) > Date.now()) return new Response((await old.text()).replace('id="beluga-web">{', 'id="beluga-web">{"kept":true,'), { headers: clean(old.headers) });
  return boot();
}
const clean = (from) => {
  const headers = new Headers(from);
  for (const gone of ['content-encoding', 'content-length', 'transfer-encoding', 'connection', UNTIL]) headers.delete(gone);
  return headers;
};

/** A request goes to a page of ours, which has the connection. While it has none and this address still answers, that does too. */
async function viaPage(request, url, clientId) {
  const own = clientId ? await clients.get(clientId) : undefined;
  const at = own ?? (await windows())[0];
  if (!at) return fetch(request);
  const { port1: port, port2 } = new MessageChannel();
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.blob();
  const plain = request.method === 'GET' ? request.clone() : undefined;
  return new Promise((resolve, reject) => {
    let out;
    let settled = false;
    const stop = new AbortController();
    const done = (fn) => {
      settled = true;
      fn();
    };
    port.onmessage = ({ data }) => {
      if ('on' in data) {
        // Only to look something up, and only an answer that's really from there.
        if (!data.on && plain) fetch(plain, { signal: stop.signal }).then((res) => (!settled && (res.ok || res.status === 404) && res.headers.get('x-content-type-options') === 'nosniff' ? done(() => (port.postMessage('stop'), resolve(res))) : undefined), () => undefined);
        return;
      }
      if (data.error) return out ? out.error(new TypeError(data.error)) : settled ? undefined : done(() => reject(new TypeError(data.error)));
      if (data.chunk) {
        out?.enqueue(new Uint8Array(data.chunk));
        return;
      }
      if (data.end) return out?.close();
      if (settled) return;
      done(() => {
        stop.abort();
        let n = 0;
        const empty = data.status === 204 || data.status === 304 || request.method === 'HEAD';
        const stream = new ReadableStream({ start: (c) => void (out = c), pull: () => void port.postMessage(n++), cancel: () => port.postMessage('stop') }, new ByteLengthQueuingStrategy({ highWaterMark: 1024 * 1024 }));
        resolve(new Response(empty ? null : stream, { status: data.status, headers: new Headers(data.headers) }));
      });
    };
    at.postMessage({ t: 'ask', method: request.method, path: url.pathname + url.search, headers: [...request.headers], body }, [port2]);
  });
}

/** Everything a start needs is here: its two pages, their code, /link.js and the icon. → whether it is */
async function whole() {
  await remember('start', (await (await kept('start'))?.text()) ?? '');
  const cache = await caches.open(DIRECT);
  for (const u of [LINK, '/icons/icon-192.png']) await cache.add(new Request(u, { cache: 'reload' }));
  for (const name of Object.keys(PAGE)) if (!(await kept(name))) await fetch(PAGE[name], { credentials: 'same-origin' }).then((res) => heard(name, res)).catch(() => undefined);
  await keepCode();
  return Boolean(await kept('full'));
}

async function setStraight({ on, gone }) {
  const cache = await caches.open(DIRECT);
  straight = on;
  await registration.navigationPreload?.[on ? 'disable' : 'enable']().catch(() => undefined);
  if (on) return void (await cache.put('/__direct/on', new Response('1')));
  await caches.delete(DIRECT);
  if (gone) {
    await forget();
    await (await caches.open(DIRECT)).put('/__direct/on', new Response('gone'));
    straight = true;
  }
}

/** The connection brought the computer's page: kept for the next start; `show`: what this window shows isn't it, so it opens again on this. */
async function came({ path, status, headers, text, show }, from) {
  const name = pageOf(path);
  if (!name) return;
  const res = () => new Response(text, { status, headers: clean(headers) });
  if (status === 401) await forget();
  else if (status === 200) {
    const until = headers.find(([k]) => k === UNTIL)?.[1];
    if (until) await keep(name, new Response(text.replace(/"frames":"[^"]*",?/, ''), { headers: { ...Object.fromEntries(clean(headers)), [UNTIL]: until } }));
  } else return;
  // The connecting part itself may be newer too.
  if (status === 200) await viaPage(new Request(LINK), new URL(LINK, location.origin), from?.id).then(async (r) => (r.ok ? (await caches.open(DIRECT)).put(LINK, r) : undefined)).catch(() => undefined);
  if (!show) return void (await keepCode(from));
  const fresh = res();
  const marked = new Headers(fresh.headers);
  marked.set('x-beluga-at', String(Date.now()));
  await (await caches.open(DIRECT)).put(`/__direct/fresh/${name}`, new Response(text, { status: 200, headers: marked }));
  from?.postMessage({ t: 'again' });
}

/** No page may show yet (the password is due, or the app is new to this phone): this one connects, and the computer says what's next. */
async function boot() {
  const gone = await removed();
  const words = gone ? ['This phone was removed', 'Beluga forgot everything it kept here. To use it again, connect this phone from your computer.'] : ['Connecting to your computer', 'It usually takes a few seconds. If your computer is asleep, wake it: this goes on by itself.'];
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>Beluga</title>${gone ? '' : '<script type="application/json" id="beluga-web">{"boot":true}</script><script src="/link.js"></script>'}<style>:root{color-scheme:light dark;--bg:#f4f5f9;--text:#1d1d1f;--dim:#5d5d63}@media (prefers-color-scheme:dark){:root{--bg:#1e1e21;--text:#ececee;--dim:#a8a8ae}}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,system-ui,Roboto,sans-serif;text-align:center}main{max-width:19rem;padding:24px}img{width:64px;height:64px;border-radius:15px;margin-bottom:18px}h1{margin:0 0 6px;font-size:20px;font-weight:650}p{margin:0;color:var(--dim);font-size:15px}${gone ? '' : '@media (prefers-reduced-motion:no-preference){img{animation:b 2.4s ease-in-out infinite}}@keyframes b{50%{transform:translateY(-6px)}}'}</style></head><body><main><img src="/icons/icon-192.png" alt=""><h1>${words[0]}</h1><p>${words[1]}</p></main></body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'self'; img-src 'self'; connect-src wss:; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" } },
  );
}

// ---- the page's code

async function code(request, url) {
  const key = url.pathname + url.search;
  const cache = await caches.open(CODE);
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await fetch(request);
  // Only what never changes under its address: an old page must not put a new version's file under the old one's.
  if (res.ok && res.type === 'basic' && /immutable/.test(res.headers.get('cache-control') ?? '')) await cache.put(key, res.clone()).catch(() => undefined);
  return res;
}

// ---- the pages

const BLOCK = /\s*<script type="application\/json" id="beluga-web">[\s\S]*?<\/script>/;
/** Every script but the one that sets light or dark before the first frame. */
const SCRIPTS = /\s*<script\b(?![^>]*first-paint)[^>]*\bsrc="[^"]*"[^>]*><\/script>/g;
const codeOf = (html) => [...html.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]).filter((u) => isCode(new URL(u, location.origin)));

/** What can be drawn before the computer answers (colours, the starting dots), and the rest: its data, then the code. */
function split(html) {
  const data = BLOCK.exec(html)?.[0] ?? '';
  const bare = html.replace(BLOCK, '');
  const scripts = [...bare.matchAll(SCRIPTS)].map((m) => m[0]).join('');
  const first = bare.replace(SCRIPTS, '');
  const end = first.lastIndexOf('</body>');
  return { first: first.slice(0, end), rest: `${data}${scripts}\n</body></html>` };
}

/**
 * A page opens from the phone at once as far as it's the same for everyone, then goes on with the computer's answer: its
 * fresh data, a new version's code, or the door. With no answer it goes on with the one kept.
 */
async function page(e, name, url) {
  const start = name === 'full' && url.searchParams.has('home') ? await (await kept('start'))?.text() : undefined;
  if (start === 'companion') return Response.redirect('/companion/');
  const old = await kept(name);
  const open = old && Number(old.headers.get(UNTIL)) > Date.now();
  const answer = Promise.resolve(e.preloadResponse).then((early) => early ?? fetch(e.request));
  if (!open) {
    const res = await answer.catch(() => undefined);
    if (!res) return away();
    e.waitUntil(heard(name, res.clone()).catch(() => undefined));
    return res;
  }
  const html = await old.text();
  const { first, rest } = split(html);
  const headers = new Headers(old.headers);
  for (const gone of ['content-encoding', 'content-length', UNTIL]) headers.delete(gone);
  const say = new TextEncoder();
  const late = answer.then(async (res) => ({ res, text: await heard(name, res) }));
  e.waitUntil(late.catch(() => undefined));
  const body = new ReadableStream({
    async start(out) {
      out.enqueue(say.encode(first));
      const got = navigator.onLine ? await Promise.race([late.catch(() => undefined), new Promise((r) => setTimeout(r, GRACE_MS))]) : undefined;
      // Not let in any more: nothing kept is shown, the page loads again at the door.
      if (got && got.text === undefined) out.enqueue(say.encode('<script src="/__beluga/gone.js"></script></body></html>'));
      else if (got) out.enqueue(say.encode(split(got.text).rest));
      else {
        out.enqueue(say.encode(rest.replace('id="beluga-web">{', 'id="beluga-web">{"kept":true,')));
        // The answer comes late, or not at all: only a closed door matters now.
        e.waitUntil(late.then(({ text }) => (text === undefined ? tellAll({ t: 'door' }) : undefined)).catch(() => undefined));
      }
      out.close();
    },
  });
  return new Response(body, { status: 200, headers });
}

/** The computer answered: the page is kept for the next time, or, when this browser isn't let in, everything kept goes. → the page, if it is one */
async function heard(name, res) {
  if (res.status === 401) return void (await forget());
  // Something between here and the computer answered, or it's just starting: as good as no answer.
  if (!res.ok) throw new Error(String(res.status));
  const text = await res.text();
  // All but the word that opens plugins' frames for this session.
  if (res.headers.get(UNTIL)) await keep(name, new Response(text.replace(/"frames":"[^"]*",?/, ''), { headers: res.headers }));
  return text;
}

async function active(request, ask = () => fetch(request)) {
  const res = await ask();
  const until = res.headers.get(UNTIL);
  if (until)
    for (const name of Object.keys(PAGE)) {
      const old = await kept(name);
      if (!old) continue;
      const headers = new Headers(old.headers);
      headers.set(UNTIL, until);
      await keep(name, new Response(await old.text(), { headers }));
    }
  return res;
}

const forget = async () => void (await Promise.all((await caches.keys()).filter((k) => k.startsWith('beluga-')).map((k) => caches.delete(k))));
const windows = () => clients.matchAll({ type: 'window', includeUncontrolled: true });
const tellAll = async (m) => void (await windows()).forEach((c) => c.postMessage(m));

/** No signal and nothing to show. */
const away = () =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>Beluga</title><style>:root{color-scheme:light dark;--bg:#f4f5f9;--text:#1d1d1f;--dim:#5d5d63;--accent:#0a66d8}@media (prefers-color-scheme:dark){:root{--bg:#1e1e21;--text:#ececee;--dim:#a8a8ae;--accent:#2f74e0}}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,system-ui,Roboto,sans-serif;text-align:center}main{max-width:20rem;padding:24px}h1{margin:0 0 6px;font-size:21px}p{margin:0 0 22px;color:var(--dim);font-size:15px}a{display:block;padding:12px;border-radius:12px;background:var(--accent);color:#fff;font-weight:600;text-decoration:none}</style></head><body><main><h1>Your computer can’t be reached</h1><p>Check this phone’s connection, and that the computer is on and awake.</p><a href="">Try Again</a></main></body></html>`,
    { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" } },
  );

// ---- what the page says

addEventListener('message', (e) => {
  const { data } = e;
  if (data?.t === 'here') e.waitUntil(here(data));
  if (data?.t === 'start') e.waitUntil(remember('start', data.start));
  if (data?.t === 'forget') e.waitUntil(forget());
  if (data?.t === 'whole?') e.waitUntil(whole().then((yes) => (yes ? e.source?.postMessage({ t: 'whole' }) : undefined)));
  if (data?.t === 'direct') e.waitUntil(setStraight(data));
  if (data?.t === 'page') e.waitUntil(came(data, e.source));
});
const remember = (name, text) => keep(name, new Response(text ?? ''));

/** A page is up: it and its code are kept, and what an older version left behind goes. */
async function here({ start, page: at }) {
  await remember('start', start);
  const name = pageOf(at);
  // Straight to the computer, the page brings its own news (`came`).
  if (!name || (await isStraight())) return;
  if (!(await kept(name))) await fetch(PAGE[name], { credentials: 'same-origin' }).then((res) => heard(name, res)).catch(() => undefined);
  await keepCode();
}

/** The code of the kept pages is fetched, and what no version uses goes. `from`: the page to fetch it through. */
async function keepCode(from) {
  const get = async (u) => ((await isStraight()) ? viaPage(new Request(u), new URL(u, location.origin), from?.id) : fetch(u));
  const shells = (await Promise.all(Object.keys(PAGE).map(async (n) => (await kept(n))?.text()))).filter(Boolean);
  const cache = await caches.open(CODE);
  const have = new Set((await cache.keys()).map((r) => new URL(r.url)).map((u) => u.pathname + u.search));
  const want = [...new Set(shells.flatMap(codeOf))];
  const next = want.filter((u) => !have.has(u)).values();
  const one = async () => {
    for (const u of next) await get(u).then((res) => (res.ok ? cache.put(u, res) : undefined), () => undefined);
  };
  await Promise.all([one(), one(), one()]);
  // Another page may still run the version before.
  if ((await windows()).length > 1) return;
  const files = await get('/__beluga/files').then((r) => (r.ok ? r.json() : undefined), () => undefined);
  if (!files) return;
  const live = new Set([...files.files, ...want]);
  for (const u of have) if (!live.has(u)) await cache.delete(u);
}

// ---- notifications

addEventListener('push', (e) => e.waitUntil(show(e)));
async function show(e) {
  const n = e.data?.json() ?? {};
  if (typeof n.badge === 'number') await navigator.setAppBadge?.(n.badge).catch(() => undefined);
  // Looking at Beluga already: it says so itself. An iPhone wants each one shown.
  if (!/iPhone|iPad|Macintosh/.test(navigator.userAgent) && (await windows()).some((c) => c.visibilityState === 'visible')) return;
  await registration.showNotification(n.title || 'Beluga', { body: n.body || '', tag: n.tag, renotify: Boolean(n.tag), icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', data: n.to ?? {} });
}

addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(open(e.notification.data));
});
async function open(to) {
  const there = (await windows()).sort((a, b) => Number(b.focused) - Number(a.focused))[0];
  if (there) {
    there.postMessage({ t: 'go', to });
    return there.focus();
  }
  const start = await (await kept('start'))?.text();
  return clients.openWindow(`${start === 'companion' ? '/companion/' : '/'}#go=${encodeURIComponent(JSON.stringify(to))}`);
}

// The push service gave this browser a new address: the computer hears it from the page, at its next start.
addEventListener('pushsubscriptionchange', () => undefined);
