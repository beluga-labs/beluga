import type { ServerResponse } from 'node:http';
import type WebSocket from 'ws';
import { BrowserSocket, browserPhone } from '../companion/browser-phone.js';
import type { CompanionHost } from '../companion/host.js';
import { parseRange } from '../companion/media-stream.js';
import { COMPANION_PIECE } from '../companion/protocol.js';
import type { WebRoute } from './web.js';

/**
 * Companion in a browser (docs/web.md): the phone app's web build at /companion/, its link at /companion-link, and the
 * videos and files it plays or saves at /companion/media/<ref>/<name>. All of it is behind the web port's own door
 * (web.ts): the same session, host and origin checks as the whole Beluga's page and socket.
 */

export const COMPANION_PAGE = '/companion/';
export const COMPANION_SOCKET = '/companion-link';
const MEDIA = /^\/companion\/media\/(out:[A-Za-z0-9_-]{1,64})\/([^/]{1,200})$/;

/** A page of Companion's own (its router reads the rest): a path under it that names no file. */
export const isCompanionPage = (pathname: string): boolean => pathname.startsWith(COMPANION_PAGE) && !pathname.startsWith('/companion/media/') && !/\.[a-z0-9]{1,8}$/i.test(pathname);

/** A browser's link, already let in: a phone to the host while it's open. */
export function adoptCompanion(host: CompanionHost | undefined, ws: WebSocket, who: Parameters<typeof browserPhone>[0]): void {
  if (!host) return ws.close(1013, 'Beluga is starting');
  host.acceptBrowser(new BrowserSocket(ws), browserPhone(who));
}

/**
 * An output by its ref, as the phone's own player and Save ask for it: whole or a range, a piece at a time and no faster
 * than it's taken. The same gate as over the link (companion/files.ts: an output, no secret, text only redacted).
 * Sounds and videos play; anything else only ever comes as a download, so nothing of it runs on Beluga's own origin.
 */
export function companionMedia(host: () => CompanionHost | undefined): WebRoute {
  const P = COMPANION_PIECE;
  const piece = async (ref: string, index: number): Promise<{ bytes: Buffer; size: number; mime: string }> => {
    const h = host();
    if (!h) throw new Error('Beluga is starting');
    const p = await h.files.piece(ref, 'full', index * P);
    return { bytes: Buffer.from(p.b64, 'base64'), size: p.size, mime: p.mime };
  };
  return async (req, res, url) => {
    const m = MEDIA.exec(decoded(url.pathname));
    if (!m) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') return say(res, 405, 'Only GET');
    const [, ref, name] = m as unknown as [string, string, string];
    const asked = /bytes\s*=\s*(\d+)/i.exec(req.headers.range ?? '');
    const guess = asked ? Math.floor(Number(asked[1]) / P) : 0;
    const first = await piece(ref, guess).catch((err: unknown) => (err instanceof Error ? err.message : 'It did not come'));
    if (typeof first === 'string') return say(res, 404, first);
    const { size, mime } = first;
    const range = parseRange(req.headers.range, size);
    if (range === 'unsatisfiable') {
      res.writeHead(416, { 'content-range': `bytes */${size}` });
      res.end();
      return true;
    }
    const plays = /^(video|audio)\/[\w.+-]+$/.test(mime) && !url.searchParams.has('save');
    const { start, end } = range ?? { start: 0, end: size - 1 };
    res.writeHead(range ? 206 : 200, {
      'content-type': plays ? mime : 'application/octet-stream',
      'content-length': String(size ? end - start + 1 : 0),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
      ...(plays ? {} : { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` }),
      ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    });
    if (req.method === 'HEAD' || !size) {
      res.end();
      return true;
    }
    for (let i = Math.floor(start / P); i <= Math.floor(end / P) && !res.destroyed; i++) {
      const got = i === guess ? first : await piece(ref, i);
      const part = got.bytes.subarray(Math.max(0, start - i * P), Math.min(got.bytes.length, end - i * P + 1));
      if (!res.write(part)) await new Promise<void>((resolve) => (res.once('drain', resolve), res.once('close', resolve)));
    }
    res.end();
    return true;
  };
}

function decoded(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return '';
  }
}

function say(res: ServerResponse, status: number, text: string): true {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
  return true;
}
