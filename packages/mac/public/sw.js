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
  if (request.method === 'POST') return url.pathname === '/active' ? e.respondWith(active(request)) : undefined;
  if (request.method !== 'GET') return;
  if (url.pathname === '/__beluga/gone.js') return e.respondWith(new Response('location.reload()', { headers: { 'content-type': 'text/javascript' } }));
  if (isCode(url) && !request.headers.has('range')) return e.respondWith(code(request, url));
  const name = request.mode === 'navigate' ? pageOf(url.pathname) : undefined;
  if (name) e.respondWith(page(e, name, url));
});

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

async function active(request) {
  const res = await fetch(request);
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
});
const remember = (name, text) => keep(name, new Response(text ?? ''));

/** A page is up: it and its code are kept, and what an older version left behind goes. */
async function here({ start, page: at }) {
  await remember('start', start);
  const name = pageOf(at);
  if (!name) return;
  if (!(await kept(name))) await fetch(PAGE[name], { credentials: 'same-origin' }).then((res) => heard(name, res)).catch(() => undefined);
  const shells = (await Promise.all(Object.keys(PAGE).map(async (n) => (await kept(n))?.text()))).filter(Boolean);
  const cache = await caches.open(CODE);
  const have = new Set((await cache.keys()).map((r) => new URL(r.url)).map((u) => u.pathname + u.search));
  const want = [...new Set(shells.flatMap(codeOf))];
  const next = want.filter((u) => !have.has(u)).values();
  const one = async () => {
    for (const u of next) await fetch(u).then((res) => (res.ok ? cache.put(u, res) : undefined), () => undefined);
  };
  await Promise.all([one(), one(), one()]);
  // Another page may still run the version before.
  if ((await windows()).length > 1) return;
  const files = await fetch('/__beluga/files').then((r) => (r.ok ? r.json() : undefined), () => undefined);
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
