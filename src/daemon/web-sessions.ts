import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { belugaHome } from '../core/home.js';

/**
 * Browsers let into the web port (docs/web.md): each is a device of yours, like a phone.
 * A one-time join link (`/join#<128-bit secret>`, 10 minutes, one use) is traded for a session
 * cookie; only the cookie's hash is kept, in ~/.beluga/web-sessions.json (0600), with what it
 * is (browser, OS), when it joined and when it was last seen. Revoking one forgets it at once.
 *
 * With a password set (web-password.ts) a browser needs both: what it has (a link, or its cookie)
 * and the password. Its session is then open or locked: it locks when it wasn't seen for a while, or
 * too long after the password was typed, and the password opens it again. Wrong ones are counted
 * per link and per browser, never for a stranger, so nobody else can use up your tries.
 */

export const JOIN_TTL_MS = 10 * 60_000;
/** A browser not seen for this long has to join again. */
export const IDLE_MS = 90 * 24 * 60 * 60_000;
/** The same while a password is set. */
export const IDLE_WITH_PASSWORD_MS = 30 * 24 * 60 * 60_000;
/** With a password: a browser not seen for this long asks for it again… */
export const LOCK_IDLE_MS = 12 * 60 * 60_000;
/** …and one in use, this long after it was typed. */
export const LOCK_AFTER_MS = 7 * 24 * 60 * 60_000;
/** Wrong passwords a join link takes before it stops working. */
export const LINK_TRIES = 5;
/** Wrong passwords a browser may type in a row before it waits, and how long after each one more. */
export const FREE_TRIES = 5;
export const WAITS_MS = [1, 5, 15, 60].map((m) => m * 60_000);
/** Join links open at once (older ones are dropped). */
const MAX_LINKS = 20;
/** last seen is written at most this often per browser. */
const SEEN_EVERY_MS = 60_000;
const MAX_SESSIONS = 100;

export const webSessionsPath = (): string => path.join(belugaHome(), 'web-sessions.json');

const Stored = z.object({
  id: z.string().regex(/^[a-f0-9]{8,32}$/),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string().max(80),
  browser: z.string().max(40),
  os: z.string().max(40),
  createdAt: z.number(),
  lastSeenAt: z.number(),
  /** When the password was typed here. None: locked while a password is set. */
  unlockedAt: z.number().optional(),
  /** Wrong passwords in a row, and when the next may be typed. */
  wrong: z.number().int().min(0).optional(),
  waitUntil: z.number().optional(),
  /** The browser this one was signed in from (an iPhone's app on the Home Screen): the same phone. */
  of: z.string().regex(/^[a-f0-9]{8,32}$/).optional(),
});
type Stored = z.infer<typeof Stored>;
const Tries = z.object({ wrong: z.number().int().min(0).optional(), waitUntil: z.number().optional() });
type Tries = z.infer<typeof Tries>;
/** `logins`: wrong passwords of a Tailscale login that has no session yet (its login takes the link's place). */
const StoredFile = z.object({ sessions: z.array(Stored).max(MAX_SESSIONS), logins: z.record(z.string().max(200), Tries).optional() });

/** What the CLI and Settings show of a browser: never its hash. */
export interface WebSessionInfo {
  readonly id: string;
  readonly name: string;
  readonly browser: string;
  readonly os: string;
  readonly createdAt: number;
  readonly lastSeenAt: number;
  /** It has to give the password before it sees anything. */
  readonly locked: boolean;
  /** The browser it was signed in from, on the same phone: removed with it. */
  readonly of?: string;
}

/** What a request's cookie is worth: a browser let in, one that must give the password first, or nobody's. */
export type Standing = { readonly id: string; readonly state: 'open' | 'locked' };

export interface JoinLink {
  readonly url: string;
  readonly expiresAt: number;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const token = (bytes: number): string => randomBytes(bytes).toString('base64url');

/** How long until the next try, 0 when one may be made now. */
const waitLeft = (t: Tries, now: number): number => Math.max(0, (t.waitUntil ?? 0) - now);
/** One more try, counted as wrong before it is checked (so many at once can't get around the count). */
function counted(t: Tries, now: number): { wrong: number; waitUntil?: number } {
  const wrong = (t.wrong ?? 0) + 1;
  const wait = wrong < FREE_TRIES ? 0 : WAITS_MS[Math.min(wrong - FREE_TRIES, WAITS_MS.length - 1)]!;
  return { wrong, ...(wait ? { waitUntil: now + wait } : {}) };
}

/** "Chrome", "macOS" from a User-Agent: enough to tell your browsers apart. */
export function describeBrowser(ua: string | undefined): { browser: string; os: string } {
  const u = ua ?? '';
  const browser = /Edg\//.test(u) ? 'Edge' : /OPR\//.test(u) ? 'Opera' : /Firefox\/|FxiOS\//.test(u) ? 'Firefox' : /Chrome\/|CriOS\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /CrOS/.test(u) ? 'ChromeOS' : /Mac OS X|Macintosh/.test(u) ? 'macOS' : /Windows/.test(u) ? 'Windows' : /Linux/.test(u) ? 'Linux' : 'a computer';
  return { browser, os };
}

export interface WebSessionsOptions {
  readonly file?: string;
  readonly now?: () => number;
  /** A browser was revoked (or locked): cut its sockets off. */
  readonly onRevoke?: (id: string) => void;
  /** A password is set: browsers lock. Default: no. */
  readonly needsPassword?: () => boolean;
}

export class WebSessions {
  private sessions = new Map<string, Stored>();
  /** Open join links: secret hash → when it expires, and the wrong passwords typed with it. */
  private links = new Map<string, { readonly expiresAt: number; readonly tries: number }>();
  private logins: Readonly<Record<string, Tries>> = {};
  private readonly file: string;
  private readonly now: () => number;
  private readonly onRevoke: (id: string) => void;
  private readonly needsPassword: () => boolean;

  constructor(opts: WebSessionsOptions = {}) {
    this.file = opts.file ?? webSessionsPath();
    this.now = opts.now ?? Date.now;
    this.onRevoke = opts.onRevoke ?? (() => undefined);
    this.needsPassword = opts.needsPassword ?? (() => false);
    this.load();
  }

  /** A new one-time join link under this base URL (http://127.0.0.1:7777). */
  link(base: string): JoinLink {
    const now = this.now();
    const live = [...this.links].filter(([, l]) => l.expiresAt > now).slice(-(MAX_LINKS - 1));
    const secret = token(16);
    const expiresAt = now + JOIN_TTL_MS;
    this.links = new Map([...live, [sha256(secret), { expiresAt, tries: 0 }]]);
    return { url: `${base.replace(/\/+$/, '')}/join#${secret}`, expiresAt };
  }

  /** Whether this secret is a link's that still works (looking doesn't use it up). */
  linkWorks(secret: string): boolean {
    const link = this.links.get(sha256(secret));
    return !!link && link.expiresAt > this.now() && link.tries < LINK_TRIES;
  }

  /**
   * One password is about to be checked for this link. Counted first: false when the link is used up.
   * Right, `spendLink` follows; wrong, `linkSpent` says whether that was the last one.
   */
  tryLink(secret: string): boolean {
    const key = sha256(secret);
    const link = this.links.get(key);
    if (!link || !this.linkWorks(secret)) return false;
    this.links = new Map(this.links).set(key, { ...link, tries: link.tries + 1 });
    return true;
  }

  /** After a wrong password: the link took its last one, and is gone. */
  linkSpent(secret: string): boolean {
    const key = sha256(secret);
    const link = this.links.get(key);
    if (!link || link.tries < LINK_TRIES) return false;
    this.links = new Map([...this.links].filter(([k]) => k !== key));
    return true;
  }

  /** Use a link up: true once, while it works. The password, when one is set, was checked before. */
  spendLink(secret: string): boolean {
    const key = sha256(secret);
    const link = this.links.get(key);
    if (!link) return false;
    this.links = new Map([...this.links].filter(([k]) => k !== key));
    return link.expiresAt > this.now();
  }

  /** Trade a join link's secret for a new browser's session: its cookie value, or undefined (wrong, used or expired). */
  redeem(secret: string, userAgent: string | undefined): { cookie: string; session: WebSessionInfo } | undefined {
    return this.spendLink(secret) ? this.admit(userAgent) : undefined;
  }

  /** A new browser, let in by a link or by your Tailscale login with the password. */
  admit(userAgent: string | undefined): { cookie: string; session: WebSessionInfo } {
    const now = this.now();
    const cookie = token(32);
    const { browser, os } = describeBrowser(userAgent);
    const stored: Stored = { id: randomBytes(6).toString('hex'), hash: sha256(cookie), name: this.uniqueName(this.nameFor(userAgent)), browser, os, createdAt: now, lastSeenAt: now, ...(this.needsPassword() ? { unlockedAt: now } : {}) };
    // The least recently seen go when there are too many (cut off like a revoke).
    const byRecent = [...this.sessions.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    const evicted = byRecent.slice(MAX_SESSIONS - 1);
    this.sessions = new Map([...byRecent.slice(0, MAX_SESSIONS - 1), stored].map((s) => [s.hash, s]));
    this.save();
    for (const gone of evicted) this.onRevoke(gone.id);
    return { cookie, session: this.info(stored) };
  }

  /**
   * The app on a phone's Home Screen, which has none of its browser's cookies: a session of its own, open just as long
   * as the one it comes from, and gone with it. Nothing when that one is gone.
   */
  admitFrom(id: string, userAgent: string | undefined): { cookie: string; session: WebSessionInfo } | undefined {
    const from = this.byId(id);
    if (!from) return undefined;
    const now = this.now();
    const open = !this.isLocked(from, now) && from.unlockedAt !== undefined;
    const cookie = token(32);
    const { browser, os } = describeBrowser(userAgent);
    // Put in directly, unlike a stranger's (`admit`): the times are its parent's, never newer.
    const stored: Stored = { id: randomBytes(6).toString('hex'), hash: sha256(cookie), name: this.uniqueName(`Beluga on ${os}`), browser, os, createdAt: now, lastSeenAt: from.lastSeenAt, of: from.of ?? from.id, ...(open ? { unlockedAt: from.unlockedAt! } : {}) };
    // As many as `admit` lets there be: the least recently seen other one goes.
    const over = [...this.sessions.values()].filter((s) => s.id !== from.id).sort((a, b) => b.lastSeenAt - a.lastSeenAt).slice(MAX_SESSIONS - 2);
    for (const gone of over) this.forget(gone.id);
    this.put(stored);
    return { cookie, session: this.info(stored) };
  }

  /**
   * Which browser this cookie value is, and whether it's open or locked; undefined: nobody's. `used`: someone uses it
   * now (they opened the page, or touched it), which is all that puts off its lock: a tab left open asks for things too.
   */
  standing(cookie: string | undefined, used = false): Standing | undefined {
    if (!cookie || cookie.length > 200) return undefined;
    const found = this.sessions.get(sha256(cookie));
    return found && this.seen(found, used);
  }

  /** The same for a browser whose connection says which it is (direct/direct.ts). */
  standingOf(id: string, used = false): Standing | undefined {
    const s = this.byId(id);
    return s && this.seen(s, used);
  }

  /** Whether this browser is one of yours still, locked or not. */
  isKnown(id: string): boolean {
    return this.byId(id) !== undefined;
  }

  /** Which browser this cookie value lets in (its id), or undefined. */
  check(cookie: string | undefined, used = false): string | undefined {
    const at = this.standing(cookie, used);
    return at?.state === 'open' ? at.id : undefined;
  }

  /** Whether this browser, by its id, is let in now and not locked. */
  isOpen(id: string): boolean {
    const s = this.byId(id);
    return s !== undefined && this.seen(s, false)?.state === 'open';
  }

  /** Until when this browser stays let in if nobody touches it again (ms): what it kept may show with no signal until then. */
  openUntil(id: string): number | undefined {
    const s = this.byId(id);
    if (!s || this.isLocked(s, this.now())) return undefined;
    return this.needsPassword() ? Math.min(s.lastSeenAt + LOCK_IDLE_MS, (s.unlockedAt ?? 0) + LOCK_AFTER_MS) : s.lastSeenAt + IDLE_MS;
  }

  /** The browsers whose sockets are open now: one whose time is up locks, and is cut off. An open socket isn't somebody using it. */
  lockDue(ids: readonly string[]): void {
    for (const s of [...this.sessions.values()]) if (ids.includes(s.id)) this.seen(s, false);
  }

  private seen(s: Stored, used: boolean): Standing | undefined {
    const now = this.now();
    if (now - s.lastSeenAt > (this.needsPassword() ? IDLE_WITH_PASSWORD_MS : IDLE_MS)) {
      this.forget(s.id);
      return undefined;
    }
    const locks = s.unlockedAt !== undefined && this.isLocked(s, now);
    const { unlockedAt, ...rest } = s;
    // Locked stays locked: what it's used for while locked must not open it again.
    const next: Stored = { ...rest, ...(unlockedAt !== undefined && !locks ? { unlockedAt } : {}), ...(used && !locks && now - s.lastSeenAt >= SEEN_EVERY_MS ? { lastSeenAt: now } : {}) };
    if (locks || next.lastSeenAt !== s.lastSeenAt) {
      this.put(next);
      if (locks) this.onRevoke(s.id);
    }
    return { id: s.id, state: this.isLocked(next, now) ? 'locked' : 'open' };
  }

  private isLocked(s: Stored, now: number): boolean {
    if (!this.needsPassword()) return false;
    return s.unlockedAt === undefined || now - s.unlockedAt >= LOCK_AFTER_MS || now - s.lastSeenAt >= LOCK_IDLE_MS;
  }

  /** Every browser must give the password again (it changed, or one was set). */
  lockAll(): void {
    const ids = [...this.sessions.values()].map((s) => s.id);
    this.sessions = new Map([...this.sessions.values()].map(({ unlockedAt: _, ...s }) => [s.hash, s]));
    this.save();
    for (const id of ids) this.onRevoke(id);
  }

  /** Forget every browser and open link (the password is gone: a locked one must not open without it). */
  forgetAll(): void {
    const ids = [...this.sessions.values()].map((s) => s.id);
    this.sessions = new Map();
    this.links = new Map();
    this.logins = {};
    this.save();
    for (const id of ids) this.onRevoke(id);
  }

  /** How long this locked browser (or Tailscale login) still has to wait before a password, in ms. */
  waitFor(who: { readonly id: string } | { readonly login: string }): number {
    return waitLeft(this.triesOf(who), this.now());
  }

  /** One password is about to be checked for it, counted first. False: it has to wait (`waitFor`). */
  tryPassword(who: { readonly id: string } | { readonly login: string }): boolean {
    const tries = this.triesOf(who);
    const now = this.now();
    if (waitLeft(tries, now) > 0) return false;
    const next = counted(tries, now);
    if ('login' in who) this.logins = { ...this.logins, [who.login]: next };
    else {
      const s = this.byId(who.id);
      if (!s) return false;
      const { waitUntil: _, ...rest } = s;
      this.sessions = new Map(this.sessions).set(s.hash, { ...rest, ...next });
    }
    this.save();
    return true;
  }

  /** The password was right: the browser is open again, under a new cookie value (the old one stops working). */
  unlock(id: string): { cookie: string; session: WebSessionInfo } | undefined {
    const s = this.byId(id);
    if (!s) return undefined;
    const now = this.now();
    const cookie = token(32);
    const { wrong: _w, waitUntil: _u, ...rest } = s;
    const next: Stored = { ...rest, hash: sha256(cookie), unlockedAt: now, lastSeenAt: now };
    this.sessions = new Map([...this.sessions].filter(([, x]) => x.id !== id)).set(next.hash, next);
    this.save();
    return { cookie, session: this.info(next) };
  }

  /** The password was right for a Tailscale login: its count starts over. */
  clearLogin(login: string): void {
    this.logins = Object.fromEntries(Object.entries(this.logins).filter(([k]) => k !== login));
    this.save();
  }

  private triesOf(who: { readonly id: string } | { readonly login: string }): Tries {
    return ('login' in who ? this.logins[who.login] : this.byId(who.id)) ?? {};
  }

  private byId(id: string): Stored | undefined {
    return [...this.sessions.values()].find((s) => s.id === id);
  }

  private put(s: Stored): void {
    this.sessions = new Map(this.sessions).set(s.hash, s);
    this.save();
  }

  list(): WebSessionInfo[] {
    return [...this.sessions.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt).map((s) => this.info(s));
  }

  /** Revoke a browser by id or name; what it was, or an error saying why not. */
  revoke(idOrName: string): WebSessionInfo {
    const want = idOrName.trim().toLowerCase();
    const byId = [...this.sessions.values()].find((s) => s.id === want);
    const byName = [...this.sessions.values()].filter((s) => s.name.toLowerCase() === want);
    const found = byId ?? (byName.length === 1 ? byName[0] : undefined);
    if (!found) throw new Error(byName.length > 1 ? `Several browsers are called "${idOrName}": revoke one by its id (${byName.map((s) => s.id).join(', ')})` : `No browser called "${idOrName}"`);
    this.forget(found.id);
    return this.info(found);
  }

  private info(s: Stored): WebSessionInfo {
    return { id: s.id, name: s.name, browser: s.browser, os: s.os, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, locked: this.isLocked(s, this.now()), ...(s.of ? { of: s.of } : {}) };
  }

  private forget(id: string): void {
    // The same phone's other one goes too.
    const gone = [...this.sessions.values()].filter((s) => s.id === id || s.of === id).map((s) => s.id);
    this.sessions = new Map([...this.sessions].filter(([, s]) => !gone.includes(s.id)));
    this.save();
    for (const one of gone) this.onRevoke(one);
  }

  /** "Chrome on Android": what a browser with no session yet is called. */
  nameFor(userAgent: string | undefined): string {
    const { browser, os } = describeBrowser(userAgent);
    return `${browser} on ${os}`;
  }

  private uniqueName(base: string): string {
    const taken = new Set([...this.sessions.values()].map((s) => s.name));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
  }

  private load(): void {
    try {
      const parsed = StoredFile.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      if (!parsed.success) return;
      this.sessions = new Map(parsed.data.sessions.map((s) => [s.hash, s]));
      this.logins = parsed.data.logins ?? {};
    } catch {
      // None yet.
    }
  }

  private save(): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ sessions: [...this.sessions.values()], ...(Object.keys(this.logins).length ? { logins: this.logins } : {}) }, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

/**
 * Wrong join attempts allowed per address, and in all, per window: a 128-bit secret can't be
 * guessed, but nobody gets to try.
 */
export class JoinLimiter {
  private failures: Array<{ at: number; who: string }> = [];

  constructor(
    private readonly perAddress = 10,
    private readonly total = 50,
    private readonly windowMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  allowed(who: string): boolean {
    const since = this.now() - this.windowMs;
    this.failures = this.failures.filter((f) => f.at > since);
    return this.failures.length < this.total && this.failures.filter((f) => f.who === who).length < this.perAddress;
  }

  failed(who: string): void {
    this.failures = [...this.failures, { at: this.now(), who }];
  }
}
