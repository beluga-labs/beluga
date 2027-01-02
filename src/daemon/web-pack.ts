import type { IncomingMessage } from 'node:http';
import { brotliCompress, constants as zlib, gzip } from 'node:zlib';
import { IMMUTABLE, type StaticFiles } from './web-static.js';
import { stamped } from './web-shell.js';
import { type WebRoute, html } from './web.js';

/**
 * A browser's first visit over the public link (docs/web.md, "How it opens fast"). Cloudflare's free tunnel refuses more
 * than some 200 requests at a time, and Beluga's page asks for more files than that, so many came back as errors and
 * the rest slowly. So the first time, a small page (packages/mac/public/ready.js) fetches everything Beluga starts with
 * as one answer, says how far it is, and puts it where the worker looks; then Beluga opens from the phone itself.
 */

const PACK = '/__beluga/pack';
/** Set by the page once it has the pack (or can't keep one): from then on `/` is Beluga. */
const READY = 'beluga_ready';

/** What Beluga's page starts with, by address. */
function startFiles(files: StaticFiles): string[] {
  const page = stamped(files.text('index.html') ?? '', files);
  return [...new Set([...page.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]!))].filter((u) => u.startsWith('/assets/') || u.includes('?v='));
}

/** `[u32 length][JSON: [{url, type, size}]][the files, one after the other]`. */
function pack(files: StaticFiles): Buffer {
  const all = startFiles(files).flatMap((url) => {
    const file = files.serve(url.split('?')[0]!, {});
    return file?.body ? [{ url, type: file.headers['content-type'] ?? 'application/octet-stream', body: file.body }] : [];
  });
  const head = Buffer.from(JSON.stringify({ cache: IMMUTABLE, files: all.map(({ url, type, body }) => ({ url, type, size: body.length })) }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(head.length);
  return Buffer.concat([length, head, ...all.map((f) => f.body)]);
}

/** GET /__beluga/pack, for a browser that is let in. */
export function packRoute(of: () => StaticFiles | undefined): WebRoute {
  const made = new WeakMap<StaticFiles, { size: number; zipped: Map<string, Promise<Buffer>> }>();
  return async (req, res, url) => {
    if (url.pathname !== PACK || req.method !== 'GET') return false;
    const files = of();
    if (!files) return false;
    const encoding = /\bbr\b/.test(String(req.headers['accept-encoding'] ?? '')) ? 'br' : 'gzip';
    const whole = made.get(files) ?? { size: 0, zipped: new Map<string, Promise<Buffer>>() };
    made.set(files, whole);
    if (!whole.zipped.has(encoding)) {
      const body = pack(files);
      whole.size = body.length;
      whole.zipped.set(encoding, new Promise((resolve, reject) => {
        const done = (err: Error | null, out: Buffer): void => (err ? reject(err) : resolve(out));
        if (encoding === 'br') brotliCompress(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 6, [zlib.BROTLI_PARAM_SIZE_HINT]: body.length } }, done);
        else gzip(body, { level: 7 }, done);
      }));
    }
    const out = await whole.zipped.get(encoding)!;
    // no-transform: what's between must not unpack it, as its length is what the page counts.
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-encoding': encoding, 'content-length': String(out.length), 'cache-control': 'no-store, no-transform', 'x-beluga-size': String(whole.size), 'x-beluga-zipped': String(out.length) });
    res.end(out);
    return true;
  };
}

/** Whether this is a browser's first look at Beluga's page. */
export const isFirstLook = (req: IncomingMessage): boolean => !new RegExp(`(?:^|;\\s*)${READY}=`).test(req.headers.cookie ?? '');

export function readyPage(res: Parameters<typeof html>[0]): void {
  html(
    res,
    200,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="#f4f5f9" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#1e1e21" media="(prefers-color-scheme: dark)"><title>Beluga</title><link rel="icon" href="/icons/favicon-32.png"><style>:root{color-scheme:light dark;--bg:#f4f5f9;--text:#1d1d1f;--dim:#5d5d63;--line:rgba(0,0,0,.09);--accent:#0a66d8}@media (prefers-color-scheme:dark){:root{--bg:#1e1e21;--text:#ececee;--dim:#a8a8ae;--line:rgba(255,255,255,.13);--accent:#5b9bf0}}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,system-ui,Roboto,sans-serif;text-align:center}main{width:min(17rem,calc(100vw - 48px))}img{width:64px;height:64px;border-radius:15px;margin-bottom:18px}h1{margin:0 0 4px;font-size:20px;font-weight:650}p{margin:0;color:var(--dim);font-size:15px;font-variant-numeric:tabular-nums}progress{display:block;width:100%;height:6px;margin:22px 0 10px;border:0;border-radius:3px;background:var(--line);overflow:hidden;appearance:none}progress::-webkit-progress-bar{background:var(--line)}progress::-webkit-progress-value{background:var(--accent);border-radius:3px;transition:width .25s}progress::-moz-progress-bar{background:var(--accent);border-radius:3px}@media (prefers-reduced-motion:no-preference){img{animation:b 2.4s ease-in-out infinite}}@keyframes b{50%{transform:translateY(-6px)}}</style></head><body><main><img src="/icons/icon-192.png" alt=""><h1>Getting Beluga ready</h1><p>Only this first time.</p><progress id="bar" max="1" value="0" aria-label="Getting Beluga ready"></progress><p id="say" role="status">&nbsp;</p></main><script src="/ready.js"></script></body></html>`,
    { 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
  );
}
