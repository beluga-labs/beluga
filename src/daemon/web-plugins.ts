import { createHmac, randomBytes } from 'node:crypto';
import { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse, request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { z } from 'zod';
import { FRAME_PATH, frameScript, rewriteCss, rewriteHtml, rewriteJs, rewriteLocation } from '../plugins/frame-rewrite.js';
import { changeFrameStore, readFrameStore } from '../plugins/frame-store.js';
import type { Plugins } from '../plugins/plugins.js';
import type { WebRoute } from './web.js';
import { packed } from './web-static.js';

/**
 * Plugins where Beluga is served (docs/plugins.md, BLG-2003). In the app, a plugin's pages and programs load from ports
 * only this computer reaches. Here they come under the page's own address instead:
 *
 * - `/__plugin/<ticket>/<key>/<rev>/<file>`: its files, from the plugins' own host, in this process.
 * - `/__plugin-run/<ticket>/<key>/<program>/<project or ->/…`: a program of it that Beluga started, and nothing else
 *   that listens on this computer. Its page is changed on the way, so its addresses work under a path.
 * - `/__plugin-mod/<key>/<rev>/<file>`: the modules of a mod that is on, for Beluga's own page alone (its cookie).
 *
 * Every answer of the first two says `sandbox` without `allow-same-origin`, so a plugin's page never has Beluga's
 * origin, opened in a frame or by itself: it reaches neither the window nor the session. Such a frame's requests carry
 * no cookie either (it is another site to them), so a ticket in the address says whose they are: one for each browser
 * session, worth nothing once that session is gone or locked, and no use without the plugin's own key after it.
 */

export const PLUGIN_FILES = '/__plugin/';
export const PLUGIN_RUN = '/__plugin-run/';
export const PLUGIN_MOD = '/__plugin-mod/';
const TICKET = /^[0-9a-f]{32,64}$/;
const KEY = /^[0-9a-f]{32}$/;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The same as its frame in the window says (packages/mac/src/plugins/PluginFrame.tsx), for when it is opened by itself. */
const PAGE_SANDBOX = 'sandbox allow-scripts allow-forms allow-downloads';
const PROGRAM_SANDBOX = `${PAGE_SANDBOX} allow-modals`;

/** A page, a style sheet or a script longer than this goes on as it is. */
const MAX_REWRITE = 30 * 1024 * 1024;
const MAX_STORED = 6 * 1024 * 1024;
const MAX_COOKIES = 60;
const MAX_HEAD = 64 * 1024;

/** A phone's proxy says this of a connection that showed a ticket and not its own secret: it may ask for plugins' parts alone (companion/full-proxy.ts). */
export const FRAMED_HEADER = 'x-beluga-framed';

/** What a program hears of the request, and what a page hears of its answer: nothing that is Beluga's business, or could change it. */
const NOT_ASKED = /^(cookie|host|connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|origin|referer|accept-encoding|forwarded|x-forwarded-.*|x-real-ip|x-beluga-.*|tailscale-.*|cf-.*|cdn-loop|true-client-ip)$/;
const ANSWERED = /^(content-(type|disposition|language|range|length|encoding|security-policy)|accept-ranges|cache-control|expires|etag|last-modified|vary|retry-after|www-authenticate|x-(?!frame-options|xss-protection|dns-prefetch).*)$/;

const StoreChange = z.object({ clear: z.boolean().optional(), set: z.record(z.string(), z.string().nullable()) });

export interface PluginFramesOptions {
  readonly plugins: () => Plugins | undefined;
  /** This session may still be served, this request among others (not revoked, not locked, and from where it may come). */
  readonly alive: (session: string, req: IncomingMessage) => boolean;
  /** Who a connection belongs to, where that was settled before any request (a phone's). */
  readonly whoOf?: (req: IncomingMessage) => string | undefined;
  readonly log?: (line: string) => void;
}

interface Run {
  readonly session: string;
  readonly key: string;
  readonly program: string;
  readonly project?: string;
  readonly plugin: string;
  readonly port: number;
  /** Where the plugin's own files are on this computer: a program's page names them ($BELUGA_PAGE_JS). */
  readonly pages: string;
  /** From "/" to "/". */
  readonly prefix: string;
  /** Its files' address here. */
  readonly files: string;
  /** What is asked for, from "/", query and all. */
  readonly rest: string;
}

export class PluginFrames {
  private readonly secret = randomBytes(32);
  private readonly sessions = new Map<string, string>();
  /** Cookies of the programs, which their pages have no place for, by session and program. */
  private readonly cookies = new Map<string, ReadonlyMap<string, string>>();
  private readonly framed = new WeakSet<object>();
  /** What is open for each session, to end with it. */
  private readonly open = new Map<string, Set<{ destroy(): unknown }>>();

  constructor(private readonly opts: PluginFramesOptions) {}

  /** What the page puts in the address of a plugin's frames. */
  ticket(session: string): string {
    const ticket = createHmac('sha256', this.secret).update(session).digest('hex').slice(0, 32);
    this.sessions.set(ticket, session);
    return ticket;
  }

  /** It was revoked or locked: what it has open ends. */
  drop(session: string): void {
    for (const x of this.open.get(session) ?? []) x.destroy();
    this.open.delete(session);
    for (const k of [...this.cookies.keys()]) if (k.startsWith(`${session}\n`)) this.cookies.delete(k);
  }

  private sessionOf(ticket: string, req: IncomingMessage): string | undefined {
    if (!TICKET.test(ticket)) return undefined;
    const known = this.opts.whoOf?.(req) ?? this.sessions.get(ticket);
    return known !== undefined && this.opts.alive(known, req) ? known : undefined;
  }

  /** Before the cookie is asked for: plugins' files and programs. */
  readonly route: WebRoute = (req, res, url) => {
    const files = url.pathname.startsWith(PLUGIN_FILES);
    const run = url.pathname.startsWith(PLUGIN_RUN);
    if (req.headers[FRAMED_HEADER] !== undefined) this.framed.add(req.socket);
    if (!files && !run) return this.framed.has(req.socket) && (say(res, 403, 'Only for plugins'), true);
    // One connection of a phone for one answer: what comes next on it may be the page's own.
    if (this.framed.has(req.socket)) res.setHeader('connection', 'close');
    if (files) this.file(req, res, url);
    else this.program(req, res);
    return true;
  };

  /** Modules of the mods that are on, for Beluga's own page (after its cookie was checked). */
  readonly mods: WebRoute = (req, res, url) => {
    if (!url.pathname.startsWith(PLUGIN_MOD)) return false;
    const [key = '', , ...rest] = url.pathname.slice(PLUGIN_MOD.length).split('/');
    const file = KEY.test(key) && (req.method === 'GET' || req.method === 'HEAD') ? this.opts.plugins()?.modFile(key, decoded(rest.join('/')) ?? '') : undefined;
    if (!file) return say(res, 404, 'No such module'), true;
    res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; sandbox" });
    res.end(req.method === 'HEAD' ? undefined : file.body);
    return true;
  };

  private file(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const [ticket = '', key = '', rev = '', ...rest] = url.pathname.slice(PLUGIN_FILES.length).split('/');
    const plugins = this.opts.plugins();
    if (!plugins || !this.sessionOf(ticket, req)) return say(res, 403, 'Not signed in');
    if (req.method !== 'GET' && req.method !== 'HEAD') return say(res, 405, 'GET only');
    if (!KEY.test(key) || !/^\d{1,9}$/.test(rev)) return say(res, 404, 'This plugin is off');
    const base = baseOf(req);
    const runs = `${base}${PLUGIN_RUN}${ticket}/${key}/`;
    const a = plugins.served(key, rest.join('/'), { own: `${base}${PLUGIN_FILES}${ticket}/${key}/${rev}/`, programs: [runs, runs.replace(/^http/, 'ws')], ancestors: base });
    const text = /^(text|application\/json|image\/svg)/.test(a.type);
    const { body, encoding } = text ? packed(Buffer.from(a.body), one(req.headers['accept-encoding'])) : { body: a.body, encoding: 'identity' };
    res.removeHeader('x-frame-options');
    res.writeHead(a.status, {
      'content-type': a.type,
      'cache-control': 'no-store',
      // Its pages have no origin, so they load its files as another site would: the address is what lets them.
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
      'content-security-policy': `${a.csp}; ${PAGE_SANDBOX}`,
      ...(encoding === 'identity' ? {} : { 'content-encoding': encoding, vary: 'Accept-Encoding' }),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  /** The program an address is for, or why not. */
  private runOf(req: IncomingMessage): Run | { readonly status: number; readonly why: string } {
    const m = /^\/__plugin-run\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)(\/[^#]*)?$/.exec(req.url ?? '');
    const session = m ? this.sessionOf(m[1]!, req) : undefined;
    if (!m || !session) return { status: 403, why: 'Not signed in' };
    const [, ticket, key, program, place] = m as unknown as [string, string, string, string, string];
    const project = place === '-' ? undefined : decoded(place);
    const at = KEY.test(key) && ID.test(program) ? this.opts.plugins()?.programPort(key, program, project) : undefined;
    if (!at) return { status: 502, why: 'This program isn’t running' };
    return { session, key, program, ...(project === undefined ? {} : { project }), ...at, prefix: `${PLUGIN_RUN}${ticket}/${key}/${program}/${place}/`, files: `${PLUGIN_FILES}${ticket}/`, rest: m[5] ?? '/' };
  }

  private program(req: IncomingMessage, res: ServerResponse): void {
    for (const name of res.getHeaderNames()) if (name !== 'connection') res.removeHeader(name);
    // For any answer, a refusal or a picture too: none is Beluga's.
    res.setHeader('content-security-policy', PROGRAM_SANDBOX);
    res.setHeader('referrer-policy', 'no-referrer');
    const origin = one(req.headers.origin);
    if (origin === 'null') {
      res.setHeader('access-control-allow-origin', 'null');
      res.setHeader('access-control-allow-credentials', 'true');
    }
    const at = this.runOf(req);
    if ('status' in at) return say(res, at.status, at.why);
    if (req.method === 'OPTIONS' && req.headers['access-control-request-method']) {
      res.writeHead(204, { 'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE', 'access-control-allow-headers': one(req.headers['access-control-request-headers']) ?? '', 'access-control-max-age': '600' });
      return void res.end();
    }
    if (at.rest.startsWith(`/${FRAME_PATH}`)) return this.own(at, req, res);
    const headers = this.asked(at, req, { 'accept-encoding': 'identity' });
    const up = httpRequest({ host: '127.0.0.1', port: at.port, method: req.method, path: at.rest, headers }, (answer) => this.answer(at, req, res, answer));
    this.keep(at.session, up);
    up.on('error', () => (res.headersSent ? res.destroy() : say(res, 502, 'This program does not answer')));
    res.on('close', () => up.destroy());
    req.pipe(up);
  }

  /** What Beluga itself answers under a program's path: its page's first script, and what the page keeps. */
  private own(at: Run, req: IncomingMessage, res: ServerResponse): void {
    const dir = this.opts.plugins()!.framesDir(at.plugin);
    const what = at.rest.slice(1 + FRAME_PATH.length);
    if (req.method === 'GET' && what === 'frame.js') {
      const { body, encoding } = packed(Buffer.from(frameScript({ prefix: at.prefix, port: at.port, files: at.files, stored: readFrameStore(dir, at.program, at.project) })), one(req.headers['accept-encoding']));
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', ...(encoding === 'identity' ? {} : { 'content-encoding': encoding }) });
      return void res.end(body);
    }
    if (req.method !== 'POST' || what !== 'storage') return say(res, 404, 'Not found');
    void read(req, MAX_STORED)
      .then((body) => changeFrameStore(dir, at.program, at.project, StoreChange.parse(JSON.parse(body.toString('utf8')))))
      .then(
        () => (res.writeHead(204), res.end()),
        (err: unknown) => say(res, 400, err instanceof Error ? err.message.slice(0, 200) : 'Not kept'),
      );
  }

  /** The request as the program would get it from its own page on this computer. */
  private asked(at: Run, req: IncomingMessage, more: Readonly<Record<string, string>>): OutgoingHttpHeaders {
    const own = `http://127.0.0.1:${at.port}`;
    const kept = this.cookies.get(jarOf(at));
    return {
      ...Object.fromEntries(Object.entries(req.headers).filter(([k]) => !NOT_ASKED.test(k))),
      ...(req.headers['sec-fetch-site'] ? { 'sec-fetch-site': 'same-origin' } : {}),
      host: `127.0.0.1:${at.port}`,
      ...(req.headers.origin ? { origin: own } : {}),
      ...(kept?.size ? { cookie: [...kept].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
      // Said, for a program that can put its addresses under a path by itself.
      'x-forwarded-prefix': at.prefix.slice(0, -1),
      'x-forwarded-host': one(req.headers.host) ?? '',
      'x-forwarded-proto': baseOf(req).startsWith('https') ? 'https' : 'http',
      ...more,
    };
  }

  private answer(at: Run, req: IncomingMessage, res: ServerResponse, answer: IncomingMessage): void {
    this.takeCookies(at, answer.headers['set-cookie']);
    const status = answer.statusCode ?? 502;
    const headers: OutgoingHttpHeaders = Object.fromEntries(Object.entries(answer.headers).filter(([k]) => ANSWERED.test(k)));
    if (answer.headers.location) headers.location = rewriteLocation(answer.headers.location, at.prefix, at.port);
    // Its own policy and ours both hold. Who frames it was ours to say.
    const policy = one(answer.headers['content-security-policy'])?.split(';').filter((d) => !/^\s*(frame-ancestors|sandbox|report-uri|report-to)\b/i.test(d)).join(';');
    headers['content-security-policy'] = policy ? `${policy}, ${PROGRAM_SANDBOX}` : PROGRAM_SANDBOX;
    headers['access-control-expose-headers'] = Object.keys(headers).join(', ');
    const type = (answer.headers['content-type'] ?? '').toLowerCase();
    const change = /^text\/html|^application\/xhtml/.test(type) ? 'html' : /^text\/css/.test(type) ? 'css' : /^(text|application)\/(x-)?(java|ecma)script/.test(type) ? 'js' : undefined;
    if (!change || req.method === 'HEAD' || status === 304 || status === 206 || Number(answer.headers['content-length'] ?? 0) > MAX_REWRITE) {
      if (change) delete headers['content-length'];
      res.writeHead(status, headers);
      // An answer that goes on (events) is heard as it comes.
      res.flushHeaders();
      return void answer.pipe(res);
    }
    void read(answer, MAX_REWRITE).then(
      (raw) => {
        const sent = unpacked(raw, one(answer.headers['content-encoding'])).toString('utf8');
        const text = this.withPages(at, change === 'html' ? rewriteHtml(sent, at.prefix, `<script src="${at.prefix}${FRAME_PATH}frame.js"></script>`) : change === 'css' ? rewriteCss(sent, at.prefix) : rewriteJs(sent, at.prefix));
        const { body, encoding } = packed(Buffer.from(text), one(req.headers['accept-encoding']));
        const { 'content-length': _l, 'content-encoding': _e, ...rest } = headers;
        // A page carries this session's address, so it is never kept.
        res.writeHead(status, { ...rest, ...(change === 'html' ? { 'cache-control': 'no-store' } : {}), ...(encoding === 'identity' ? {} : { 'content-encoding': encoding, vary: 'Accept-Encoding' }), 'content-length': String(body.length) });
        res.end(body);
      },
      () => (res.headersSent ? res.destroy() : say(res, 502, 'This program sent too much')),
    );
  }

  /** The plugin's own files as a program names them ($BELUGA_PAGE_JS, on this computer's port), where they are here. */
  private withPages(at: Run, text: string): string {
    return text.replaceAll(at.pages, () => `${at.files}${new URL(at.pages).pathname.slice(1)}`);
  }

  private takeCookies(at: Run, set: readonly string[] | undefined): void {
    if (!set?.length) return;
    const jar = new Map(this.cookies.get(jarOf(at)));
    for (const line of set) {
      const [pair = '', ...attrs] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      if (eq < 1 || /[\r\n]/.test(line)) continue;
      const gone = attrs.some((a) => /^\s*max-age\s*=\s*(0|-\d+)\s*$/i.test(a) || (/^\s*expires\s*=/i.test(a) && Date.parse(a.slice(a.indexOf('=') + 1)) < Date.now()));
      if (gone) jar.delete(name);
      else if (jar.has(name) || jar.size < MAX_COOKIES) jar.set(name, pair.slice(eq + 1).trim());
    }
    this.cookies.set(jarOf(at), jar);
  }

  private keep(session: string, x: { destroy(): unknown; once(event: 'close', fn: () => void): unknown }): void {
    const all = this.open.get(session) ?? new Set();
    this.open.set(session, all.add(x));
    x.once('close', () => all.delete(x));
  }

  /** A program's WebSocket → whether it was for one (or refused here). */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const mine = (req.url ?? '').startsWith(PLUGIN_RUN);
    if (req.headers[FRAMED_HEADER] === undefined && !this.framed.has(req.socket) && !mine) return false;
    const refuse = (status: number, text: string): true => (socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`), socket.destroy(), true);
    if (!mine) return refuse(403, 'Forbidden');
    const at = this.runOf(req);
    if ('status' in at) return refuse(at.status, at.status === 403 ? 'Forbidden' : 'Bad Gateway');
    const up = connect(at.port, '127.0.0.1');
    this.keep(at.session, up);
    this.keep(at.session, socket);
    const end = (): void => void (up.destroy(), socket.destroy());
    for (const s of [up, socket]) s.on('error', end).on('close', end);
    up.once('connect', () => {
      const headers = this.asked(at, req, { connection: 'Upgrade', upgrade: 'websocket' });
      up.write(`GET ${at.rest} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${String(v)}\r\n`).join('')}\r\n`);
      if (head.length) up.write(head);
      socket.pipe(up);
    });
    // The program's answer: whatever it says besides the handshake (a cookie, above all) isn't Beluga's to pass on.
    let first = Buffer.alloc(0);
    const hear = (data: Buffer): void => {
      first = Buffer.concat([first, data]);
      const to = first.indexOf('\r\n\r\n');
      if (to < 0) return first.length > MAX_HEAD ? end() : undefined;
      up.off('data', hear);
      const [status = '', ...lines] = first.subarray(0, to).toString('latin1').split('\r\n');
      if (!/^HTTP\/1\.1 101 /.test(status)) return void refuse(502, 'Bad Gateway');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.filter((l) => /^(upgrade|connection|sec-websocket-[a-z]+):/i.test(l)).map((l) => `${l}\r\n`).join('')}\r\n`);
      if (first.length > to + 4) socket.write(first.subarray(to + 4));
      up.pipe(socket);
    };
    up.on('data', hear);
    return true;
  }
}

const jarOf = (at: Run): string => `${at.session}\n${at.key}\n${at.program}\n${at.project ?? ''}`;
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const baseOf = (req: IncomingMessage): string => `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}`;

function decoded(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

function unpacked(raw: Buffer, encoding: string | undefined): Buffer {
  const max = { maxOutputLength: MAX_REWRITE * 2 };
  return encoding === 'gzip' ? gunzipSync(raw, max) : encoding === 'br' ? brotliDecompressSync(raw, max) : encoding === 'deflate' ? inflateSync(raw, max) : raw;
}

function read(from: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const all: Buffer[] = [];
    let size = 0;
    from.on('data', (d: Buffer) => {
      size += d.length;
      if (size > max) return void (from.destroy(), reject(new Error('Too much')));
      all.push(d);
    });
    from.once('end', () => resolve(Buffer.concat(all)));
    from.once('error', reject);
    from.once('close', () => reject(new Error('It closed')));
  });
}

function say(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}
