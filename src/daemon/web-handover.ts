import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import { belugaHome } from '../core/home.js';
import { HAND_PAGE, PAGE_CSP } from './web-door-page.js';
import { type LimitFor, fromOwnPage, readBody, sessionCookie, setCookie, viaHttps } from './web-join.js';
import type { WebSessions } from './web-sessions.js';
import { type WebRoute, html, json } from './web.js';

/**
 * An iPhone's app on the Home Screen has a storage of its own: none of what Safari was let in with. So its icon
 * carries the sign-in over (docs/web.md, "Connect a phone"): the manifest a let-in browser gets there names a start
 * address with a token, good once, for a day. The app trades it for a session of its own, which is open no longer than
 * the one it came from and is removed with it. Kept as hashes, 0600. Other phones share the browser's storage and get
 * the plain manifest (Android's would pass the address on to the service that makes the app).
 */

export const HAND_TTL_MS = 24 * 60 * 60_000;
/** Safari asks for the manifest more than once: the last few of a browser all work, until one is used. */
const MAX_EACH = 4;
const MAX_ALL = 200;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const MAX_BODY = 1024;

export const handoverPath = (): string => path.join(belugaHome(), 'web-handover.json');
const Kept = z.array(z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/), session: z.string().max(40), until: z.number() })).max(MAX_ALL);
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export class Handovers {
  private kept: z.infer<typeof Kept> = [];

  constructor(
    private readonly file = handoverPath(),
    private readonly now: () => number = Date.now,
  ) {
    try {
      this.kept = Kept.parse(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      // None yet.
    }
  }

  /** A token for this browser's app. */
  give(session: string, ttl = HAND_TTL_MS): string {
    const token = randomBytes(16).toString('base64url');
    const live = this.kept.filter((k) => k.until > this.now());
    const mine = live.filter((k) => k.session === session).slice(-(MAX_EACH - 1));
    this.keep([...live.filter((k) => k.session !== session), ...mine, { hash: sha256(token), session, until: this.now() + ttl }].slice(-MAX_ALL));
    return token;
  }

  /** Whose it is, once: that browser's other tokens go with it. */
  take(token: string): string | undefined {
    const hash = sha256(token);
    const found = this.kept.find((k) => k.hash === hash);
    if (!found) return undefined;
    this.forget(found.session);
    return found.until > this.now() ? found.session : undefined;
  }

  /** The browser was removed (or its app is there). */
  forget(session: string): void {
    if (this.kept.some((k) => k.session === session)) this.keep(this.kept.filter((k) => k.session !== session));
  }

  private keep(next: z.infer<typeof Kept>): void {
    this.kept = next;
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

/** Safari, whose apps (on the Home Screen, in the Dock) start with an empty storage. */
const ownStorage = (ua: string | undefined): boolean => /iPhone|iPad/.test(ua ?? '') || (/Macintosh/.test(ua ?? '') && /Version\/[\d.]+.*Safari\//.test(ua ?? ''));

export interface HandoverOptions {
  readonly handovers: Handovers;
  readonly sessions: WebSessions;
  /** The open session of a request. */
  readonly sessionOf: (req: IncomingMessage) => string | undefined;
  readonly limitFor: LimitFor;
  /** The built UI's folder: where the plain manifest is. */
  readonly root: () => string | undefined;
  /** It came by the icon's code (direct/code.ts): what it finds this computer with from here on. */
  readonly bind?: (req: IncomingMessage, session: string) => Promise<object | undefined>;
  /** Beluga was opened from the Home Screen of the phone this browser is on. */
  readonly onHome: (session: string, app?: string) => void;
  readonly log?: (line: string) => void;
}

/** GET /manifest.webmanifest and /?hand=…, POST /home: answered before a browser is let in, after the door's own. */
export function handoverRoute(o: HandoverOptions): WebRoute {
  return async (req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') {
      const session = ownStorage(req.headers['user-agent']) ? o.sessionOf(req) : undefined;
      const root = o.root();
      if (!session || !root || o.sessions.list().find((s) => s.id === session)?.of) return false;
      const plain = JSON.parse(readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8')) as Record<string, unknown>;
      json(res, 200, { ...plain, start_url: `/?home&hand=${o.handovers.give(session)}` }, { 'content-type': 'application/manifest+json' });
      return true;
    }
    // Opened from the icon with no sign-in of its own yet: a page that trades the token, and takes it out of the address.
    if (req.method === 'GET' && url.pathname === '/' && url.searchParams.has('hand')) {
      if (o.sessions.standing(sessionCookie(req, viaHttps(req)))) return false;
      html(res, 200, HAND_PAGE, { 'content-security-policy': PAGE_CSP });
      return true;
    }
    if (url.pathname !== '/home' || req.method !== 'POST') return false;
    if (!fromOwnPage(req, res)) return true;
    const mine = o.sessionOf(req);
    const token = tokenIn(await readBody(req, MAX_BODY));
    if (mine) {
      // Its browser's storage was there after all (Android, or an iPhone that took the cookie along).
      o.handovers.forget(mine);
      o.onHome(o.sessions.list().find((s) => s.id === mine)?.of ?? mine, mine);
      json(res, 200, { ok: true });
      return true;
    }
    const { limiter, who } = o.limitFor(req);
    if (!token || !limiter.allowed(who)) return json(res, token ? 429 : 400, { error: 'This icon can’t open Beluga yet' }), true;
    const from = o.handovers.take(token);
    const made = from && o.sessions.admitFrom(from, req.headers['user-agent']);
    if (!made) {
      limiter.failed(who);
      json(res, 401, { error: 'This icon was made too long ago. Open Beluga in your browser and add it again.' });
      return true;
    }
    o.log?.(`web: ${made.session.name} opened from the Home Screen (${made.session.id}, of ${from})`);
    const direct = await o.bind?.(req, made.session.id);
    json(res, 200, { ok: true, ...(direct ? { direct } : {}) }, { 'set-cookie': setCookie(made.cookie, (req.headers.origin ?? '').startsWith('https:')) });
    o.onHome(from, made.session.id);
    return true;
  };
}

const tokenIn = (body: string | undefined): string | undefined => {
  try {
    const { token } = JSON.parse(body ?? '') as { token?: unknown };
    return typeof token === 'string' && TOKEN.test(token) ? token : undefined;
  } catch {
    return undefined;
  }
};
