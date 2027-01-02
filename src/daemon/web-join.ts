import type { IncomingMessage, ServerResponse } from 'node:http';
import { ASK_PAGE, CLOSED_PAGE, JOIN_PAGE, PAGE_CSP, unlockPage } from './web-door-page.js';
import type { WebPassword } from './web-password.js';
import { type JoinLimiter, type WebSessionInfo, type WebSessions } from './web-sessions.js';
import { KNOWN_POINTS } from '../direct/meeting.js';
import { type WebRoute, html, json, sameOrigin, straightTo } from './web.js';

/**
 * The web port's doors for a browser that isn't let in yet: the join page (it clears the link's
 * secret from the address bar, asks for the password when one is set, and trades both for a session
 * cookie), the password page of a browser that locked, and the Ask for a link page everything else
 * shows until then. A password is only ever checked for a browser that has a good link, a cookie
 * of its own, or your Tailscale login: a stranger with the address gets nowhere near it.
 */

export const COOKIE = 'beluga_session';
/** On https the cookie gets the __Host- prefix: Secure, this host only, path /. */
export const SECURE_COOKIE = `__Host-${COOKIE}`;
/** Browsers keep a cookie 400 days at most; the server forgets an idle one long before (web-sessions.ts). */
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const MAX_BODY = 4096;
const USED_LINK = 'This link was already used or has expired. Ask for a new one: run beluga web on the computer Beluga runs on.';

/** The session cookie's value in a request, if it has one: on https only the __Host- one (no other port or path could have set it). */
export function sessionCookie(req: IncomingMessage, https = false): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const values = new Map<string, string>();
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0) values.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return https ? values.get(SECURE_COOKIE) : (values.get(COOKIE) ?? values.get(SECURE_COOKIE));
}

/** Whether the browser reached this over https (a TLS proxy in front says so, or the page's own Origin does). */
export const viaHttps = (req: IncomingMessage): boolean => req.headers['x-forwarded-proto'] === 'https' || (req.headers.origin ?? '').startsWith('https:');

/** The Set-Cookie for a new session: never readable by scripts, never sent from another site. */
export function setCookie(value: string, https: boolean, maxAge = COOKIE_MAX_AGE): string {
  return `${https ? SECURE_COOKIE : COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${https ? '; Secure' : ''}`;
}

/** Which limiter counts a request's wrong tries, and under whose name (a public tunnel's visitors get their own, stricter one). */
export type LimitFor = (req: IncomingMessage) => { readonly limiter: JoinLimiter; readonly who: string };

export interface DoorOptions {
  readonly sessions: WebSessions;
  readonly password: WebPassword;
  readonly limitFor: LimitFor;
  /** Your own Tailscale login, as Serve vouches for it: it takes the link's place. */
  readonly trustedLogin?: (req: IncomingMessage) => string | undefined;
  /** Through the public address. */
  readonly isPublic?: (req: IncomingMessage) => boolean;
  /** Whose connection this is, where that was settled before any request (straight to this computer: direct/direct.ts). */
  readonly direct?: (req: IncomingMessage) => string | undefined;
  /** It came by a code (direct/code.ts) and is let in now: what it finds this computer with from here on. */
  readonly bind?: (req: IncomingMessage, session: string) => Promise<object | undefined>;
  /** A new browser was let in. */
  readonly onSignIn?: (browser: WebSessionInfo) => void;
  /** A good link was opened (web-connect.ts follows it on the computer's screen): its password is asked for, was wrong, or too often. */
  readonly onLink?: (what: 'asked' | 'wrong' | 'spent', userAgent: string | undefined) => void;
  /** Too many wrong passwords: a link stopped working, or a browser has to wait. */
  readonly onWrong?: (what: 'link' | 'browser', browser: string) => void;
  readonly log?: (line: string) => void;
}

const page = (res: ServerResponse, status: number, body: string): void => html(res, status, body, { 'content-security-policy': PAGE_CSP });
/** The same page for a browser whose connection comes straight: it makes that connection itself (/link.js), also to send the password. */
const straightPage = (res: ServerResponse, status: number, body: string): void =>
  html(res, status, body.replace('<head>', '<head><script src="/link.js"></script>'), { 'content-security-policy': PAGE_CSP.replace("script-src ", "script-src 'self' ").replace("connect-src 'self'", `connect-src 'self' ${straightTo(KNOWN_POINTS).join(' ')}`) });
const standingOf = (door: DoorOptions, req: IncomingMessage) => {
  const id = door.direct?.(req);
  return id === undefined ? door.sessions.standing(sessionCookie(req, viaHttps(req))) : door.sessions.standingOf(id);
};
/** Your Tailscale login, when it still has to give the password. */
const loginAtDoor = (door: DoorOptions, req: IncomingMessage): string | undefined => (door.password.isSet ? door.trustedLogin?.(req) : undefined);

/** The public address answers nothing while there is no password, and never over plain http. */
export const closedFor = (door: Pick<DoorOptions, 'password' | 'isPublic'>, req: IncomingMessage): boolean => (door.isPublic?.(req) ?? false) && (!door.password.isSet || req.headers['x-forwarded-proto'] === 'http');

/** Answer a browser that isn't let in: the page that says what to do for a page load, a plain 401 for the rest. */
export function locked(door: DoorOptions): (req: IncomingMessage, res: ServerResponse, url: URL) => void {
  return (req, res, url) => {
    // What it still meant to send isn't waited for.
    if (req.method !== 'GET' && req.method !== 'HEAD') res.setHeader('connection', 'close');
    if (url.pathname === '/__beluga/endpoint') return json(res, 401, { error: 'This browser is signed out of Beluga', signedOut: true });
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html' || (req.headers.accept ?? '').includes('text/html'))) {
      const show = door.direct?.(req) === undefined ? page : straightPage;
      const at = standingOf(door, req);
      const login = at ? undefined : loginAtDoor(door, req);
      if (at || login) return show(res, 401, unlockPage(door.sessions.waitFor(at ? { id: at.id } : { login: login! })));
      return show(res, 401, ASK_PAGE);
    }
    res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end('Not signed in');
  };
}

/** A few words of JSON don't take longer, and nobody who isn't let in yet may hold a connection open. */
const BODY_WAIT_MS = 10_000;

export function readBody(req: IncomingMessage, limit: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const late = setTimeout(() => {
      resolve(undefined);
      req.destroy();
    }, BODY_WAIT_MS);
    req.once('close', () => clearTimeout(late));
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        resolve(undefined);
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      clearTimeout(late);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => resolve(undefined));
  });
}

/** Whether a POST may be heard: JSON, from this page itself. Any other site's form or fetch stops here (CSRF, login CSRF). */
export function fromOwnPage(req: IncomingMessage, res: ServerResponse): boolean {
  const site = req.headers['sec-fetch-site'];
  if (!sameOrigin(req.headers.origin, req.headers.host) || (site !== undefined && site !== 'same-origin')) {
    json(res, 403, { error: 'Open the link in this browser’s address bar' });
    return false;
  }
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
    json(res, 415, { error: 'Expected JSON' });
    return false;
  }
  return true;
}

async function fieldsOf(req: IncomingMessage): Promise<{ secret?: string; password?: string }> {
  try {
    const body = JSON.parse((await readBody(req, MAX_BODY)) ?? '') as { secret?: unknown; password?: unknown };
    return { ...(typeof body.secret === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(body.secret) ? { secret: body.secret } : {}), ...(typeof body.password === 'string' && body.password ? { password: body.password } : {}) };
  } catch {
    return {};
  }
}

const overHttps = (req: IncomingMessage): boolean => (req.headers.origin ?? '').startsWith('https:');
const busy = (res: ServerResponse): void => json(res, 503, { error: 'Beluga is checking other passwords. Try again in a moment.', password: true }, { 'retry-after': '3' });

/** The public address's own rules, before anything else is looked at: https only, and closed until there is a password. */
function publicGate(door: DoorOptions): WebRoute {
  return (req, res, url) => {
    if (viaHttps(req)) res.setHeader('strict-transport-security', 'max-age=31536000');
    if (!door.isPublic?.(req)) return false;
    if (req.headers['x-forwarded-proto'] === 'http') {
      if (req.method === 'GET' || req.method === 'HEAD') {
        res.writeHead(308, { location: `https://${req.headers.host}${url.pathname}`, 'cache-control': 'no-store' });
        res.end();
      } else json(res, 403, { error: 'Use https' });
      return true;
    }
    if (door.password.isSet) return false;
    if (url.pathname === '/icons/icon-192.png' || url.pathname === '/icons/favicon-32.png') return false;
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/join' || (req.headers.accept ?? '').includes('text/html'))) page(res, 401, CLOSED_PAGE);
    else json(res, 401, { error: 'Set a password for browsers on the computer Beluga runs on first', signedOut: true });
    return true;
  };
}

/** GET /join: the page; POST /join: the exchange (same origin only, rate-limited, once per link, with the password). */
function joinRoute(door: DoorOptions): WebRoute {
  const { sessions, password } = door;
  return async (req, res, url) => {
    if (url.pathname !== '/join') return false;
    if (req.method === 'GET') {
      page(res, 200, JOIN_PAGE);
      return true;
    }
    if (req.method !== 'POST') {
      json(res, 405, { error: 'Method not allowed' });
      return true;
    }
    if (!fromOwnPage(req, res)) return true;
    const { limiter, who } = door.limitFor(req);
    const { secret, password: typed } = await fieldsOf(req);
    const at = standingOf(door, req);
    // Already in: a link opened again from a message or a bookmark just opens Beluga, and a new one stays unused.
    if (at?.state === 'open') {
      json(res, 200, { ok: true });
      return true;
    }
    // A good link always works (junk can't lock its owner out); only wrong ones count, and too many are refused unread.
    if (!secret || !sessions.linkWorks(secret)) {
      if (at) json(res, 200, { ok: true });
      else if (!limiter.allowed(who)) json(res, 429, { error: 'Too many tries. Wait a few minutes, then ask for a new link.' }, { 'retry-after': '600' });
      else {
        limiter.failed(who);
        json(res, 401, { error: USED_LINK });
      }
      return true;
    }
    if (password.isSet) {
      if (!typed) {
        door.onLink?.('asked', req.headers['user-agent']);
        json(res, 401, { password: true });
        return true;
      }
      if (password.busy) {
        busy(res);
        return true;
      }
      if (!sessions.tryLink(secret)) {
        json(res, 401, { error: USED_LINK });
        return true;
      }
      if (!(await password.verify(typed))) {
        const spent = sessions.linkSpent(secret);
        door.onLink?.(spent ? 'spent' : 'wrong', req.headers['user-agent']);
        if (spent) door.onWrong?.('link', sessions.nameFor(req.headers['user-agent']));
        json(res, 401, spent ? { error: 'Too many wrong passwords: this link no longer works. Ask for a new one on the computer Beluga runs on.' } : { password: true, error: 'That isn’t the password. Try again.' });
        return true;
      }
    }
    if (!sessions.spendLink(secret)) {
      json(res, 401, { error: USED_LINK });
      return true;
    }
    // A browser that was let in before and locked is the same one, open again.
    const back = at && sessions.unlock(at.id);
    await letIn(door, req, res, back ?? sessions.admit(req.headers['user-agent']), !back);
    return true;
  };
}

async function letIn(door: DoorOptions, req: IncomingMessage, res: ServerResponse, joined: { cookie: string; session: WebSessionInfo }, isNew: boolean): Promise<void> {
  const direct = await door.bind?.(req, joined.session.id);
  door.log?.(`web: ${joined.session.name} ${isNew ? 'joined' : 'gave the password'} (${joined.session.id})`);
  json(res, 200, { ok: true, name: joined.session.name, ...(direct ? { direct } : {}) }, { 'set-cookie': setCookie(joined.cookie, overHttps(req)) });
  if (isNew) door.onSignIn?.(joined.session);
}

/** POST /unlock: a browser let in before (or your Tailscale login) gives the password. Wrong ones make it wait, longer each time. */
function unlockRoute(door: DoorOptions): WebRoute {
  const { sessions, password } = door;
  return async (req, res, url) => {
    if (url.pathname !== '/unlock' || req.method !== 'POST') return false;
    if (!fromOwnPage(req, res)) return true;
    const { password: typed } = await fieldsOf(req);
    const at = standingOf(door, req);
    if (at?.state === 'open') {
      json(res, 200, { ok: true });
      return true;
    }
    const login = at ? undefined : loginAtDoor(door, req);
    const who = at ? { id: at.id } : login ? { login } : undefined;
    if (!who) {
      json(res, 401, { error: 'This browser is signed out of Beluga', signedOut: true });
      return true;
    }
    if (!typed) {
      json(res, 400, { error: 'Type the password.' });
      return true;
    }
    if (password.busy) {
      busy(res);
      return true;
    }
    const wait = (status: number): void => {
      const seconds = Math.ceil(sessions.waitFor(who) / 1000);
      json(res, status, { error: 'That isn’t the password. Try again.', ...(seconds ? { wait: seconds } : {}) }, seconds ? { 'retry-after': String(seconds) } : {});
    };
    if (!sessions.tryPassword(who)) {
      wait(429);
      return true;
    }
    if (!(await password.verify(typed))) {
      if (sessions.waitFor(who) > 0) door.onWrong?.('browser', at ? (sessions.list().find((s) => s.id === at.id)?.name ?? 'A browser') : sessions.nameFor(req.headers['user-agent']));
      wait(401);
      return true;
    }
    if (login) sessions.clearLogin(login);
    const joined = at ? sessions.unlock(at.id) : sessions.admit(req.headers['user-agent']);
    if (joined) await letIn(door, req, res, joined, !at);
    else json(res, 401, { error: 'This browser is signed out of Beluga', signedOut: true });
    return true;
  };
}

/** POST /sign-out: this browser forgets Beluga, and Beluga forgets it (a hotel's computer). */
function signOutRoute(door: DoorOptions): WebRoute {
  return (req, res, url) => {
    if (url.pathname !== '/sign-out' || req.method !== 'POST') return false;
    if (!fromOwnPage(req, res)) return true;
    const at = standingOf(door, req);
    if (!at) {
      json(res, 409, { error: 'Your Tailscale login lets this browser in: there is nothing to sign out of here.' });
      return true;
    }
    const gone = door.sessions.revoke(at.id);
    door.log?.(`web: ${gone.name} signed itself out (${gone.id})`);
    // What the page kept here (its cached files, its window's choices) goes too. The cookie goes by itself: "cookies" would clear a whole domain's.
    json(res, 200, { ok: true }, { 'set-cookie': setCookie('', overHttps(req), 0), 'clear-site-data': '"cache", "storage"' });
    return true;
  };
}

/** Every route answered before a browser is let in, in order. */
export const doorRoutes = (door: DoorOptions): WebRoute[] => [publicGate(door), joinRoute(door), unlockRoute(door), signOutRoute(door)];

/** POST /active: someone touched the page (packages/mac/src/lib/web-active.ts says so now and then). */
const ACTIVE = '/active';

/** Whether this request means somebody is at the browser: they opened the page, or its own script says they touched it. What a tab asks for by itself doesn't. */
export const inUse = (req: IncomingMessage): boolean => {
  const at = (req.url ?? '').split('?')[0];
  return (req.method === 'GET' && (at === '/' || at === '/index.html' || at === '/companion/')) || (req.method === 'POST' && at === ACTIVE && sameOrigin(req.headers.origin, req.headers.host));
};

export const activeRoute: WebRoute = (req, res, url) => {
  if (url.pathname !== ACTIVE || req.method !== 'POST') return false;
  if (!fromOwnPage(req, res)) return true;
  res.writeHead(204, { 'cache-control': 'no-store' });
  res.end();
  return true;
};
