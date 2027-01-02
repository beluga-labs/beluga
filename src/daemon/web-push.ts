import { type KeyObject, createCipheriv, createECDH, createPrivateKey, createHash, hkdfSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import type { Nudge } from '../companion/push.js';
import { belugaHome } from '../core/home.js';
import { notifies, readPrefs } from '../shared/notice-prefs.js';
import { fromOwnPage, readBody } from './web-join.js';
import { type WebRoute, json } from './web.js';

/**
 * Notifications in a browser with the page closed (docs/web.md, Installing it): Web Push, sent by this computer itself to
 * the browser maker's push service (RFC 8030), with no server of Beluga's between. What it says is encrypted to that one
 * browser (RFC 8291), so the service sees only that something came, when, and how long it is. Each belongs to the session
 * the browser was let in by: signed out or removed, it's forgotten; locked, it says that something waits and not what.
 */

/** The browser makers' push services. Only these are ever posted to: a browser names the address, and this computer calls it. */
const SERVICES: readonly RegExp[] = [/^fcm\.googleapis\.com$/, /^(?:[a-z0-9-]+\.)*push\.apple\.com$/, /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^(?:[a-z0-9-]+\.)+notify\.windows\.com$/];

export function pushService(endpoint: string): URL | undefined {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && SERVICES.some((s) => s.test(url.hostname)) ? url : undefined;
  } catch {
    return undefined;
  }
}

const b64 = z.string().regex(/^[A-Za-z0-9_-]+$/).max(200);
const Prefs = z.object({ needsYou: z.boolean(), done: z.boolean(), problems: z.boolean(), mentions: z.boolean(), pod: z.boolean(), dnd: z.object({ until: z.number().optional() }).nullable().optional() }).partial();
const Subscription = z.object({ endpoint: z.string().max(1000), keys: z.object({ p256dh: b64, auth: b64 }) });
const Kept = Subscription.extend({ session: z.string().max(200), name: z.string().max(80), os: z.string().max(40).optional(), prefs: Prefs.optional() });
type Kept = z.infer<typeof Kept>;
const Asked = z.union([z.object({ off: z.literal(true) }), z.object({ subscription: Subscription, prefs: Prefs.optional() })]);
const Stored = z.object({ key: z.string(), phones: z.array(Kept) });
const MAX_PHONES = 50;

/** The message for one browser: aes128gcm of RFC 8188, its key agreed as RFC 8291 says. `own`, `salt`: fixed in tests. */
export function seal(text: string, to: { readonly p256dh: string; readonly auth: string }, own?: Buffer, salt = randomBytes(16)): Buffer {
  const theirs = Buffer.from(to.p256dh, 'base64url');
  const ecdh = createECDH('prime256v1');
  if (own) ecdh.setPrivateKey(own);
  else ecdh.generateKeys();
  const mine = ecdh.getPublicKey();
  const derive = (secret: Uint8Array, withSalt: Uint8Array, info: Buffer, length: number): Buffer => Buffer.from(hkdfSync('sha256', secret, withSalt, info, length));
  const agreed = derive(ecdh.computeSecret(theirs), Buffer.from(to.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32);
  const cipher = createCipheriv('aes-128-gcm', derive(agreed, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), derive(agreed, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  // 2: the last (and only) record.
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
}

/** Who sends, for the push service (RFC 8292): signed with this Beluga's own key, good for half a day at this service only. */
export function vapid(service: URL, key: KeyObject, publicKey: string, now: number): string {
  const part = (v: object): string => Buffer.from(JSON.stringify(v)).toString('base64url');
  const text = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: service.origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'https://github.com/beluga-labs/beluga' })}`;
  return `vapid t=${text}.${sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}, k=${publicKey}`;
}

const clipped = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export interface WebPushOptions {
  /** How this browser stands: `gone` forgets its notifications, `off` sends it none for now. */
  readonly standing: (session: string) => 'open' | 'locked' | 'gone' | 'off';
  readonly file?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

export class WebPush {
  private readonly file: string;
  private readonly now: () => number;
  private key?: { readonly secret: KeyObject; readonly raw: string; readonly pub: string };
  private phones: readonly Kept[] = [];

  constructor(private readonly opts: WebPushOptions) {
    this.file = opts.file ?? path.join(belugaHome(), 'web-push.json');
    this.now = opts.now ?? Date.now;
    try {
      const kept = Stored.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      if (kept.success) {
        this.key = keyFrom(kept.data.key);
        this.phones = kept.data.phones;
      }
    } catch {
      // Nobody asked yet.
    }
  }

  /** What a browser subscribes with. Made the first time one asks. */
  get publicKey(): string {
    if (!this.key) {
      const ecdh = createECDH('prime256v1');
      ecdh.generateKeys();
      this.key = keyFrom(ecdh.getPrivateKey().toString('base64url'));
      this.save();
    }
    return this.key.pub;
  }

  /** The browsers to tell, each once however many phones share a Tailscale login. */
  to(): { readonly session: string; readonly name: string; readonly os?: string }[] {
    return [...new Map(this.phones.filter((p) => this.opts.standing(p.session) !== 'gone').map((p) => [p.session, { session: p.session, name: p.name, ...(p.os ? { os: p.os } : {}) }])).values()];
  }

  /** Forget those whose browser was signed out or removed. */
  sweep(gone: (session: string) => boolean = (s) => this.opts.standing(s) === 'gone'): void {
    this.keepOnly((p) => !gone(p.session));
  }

  private keepOnly(wanted: (p: Kept) => boolean): void {
    const left = this.phones.filter(wanted);
    if (left.length === this.phones.length) return;
    this.phones = left;
    this.save();
  }

  /** Tell this session's browsers. `waiting`: how many things need you, for the icon's badge. */
  async tell(session: string, nudge: Nudge, waiting: number): Promise<void> {
    await Promise.all(this.phones.filter((p) => p.session === session).map((p) => this.send(p, nudge, waiting).catch((err: unknown) => this.opts.log?.(`web push: ${p.name}: ${err instanceof Error ? err.message : String(err)}`))));
  }

  private async send(p: Kept, nudge: Nudge, waiting: number): Promise<void> {
    const service = pushService(p.endpoint);
    const standing = this.opts.standing(p.session);
    if (!service || standing === 'gone' || standing === 'off' || !notifies(readPrefs(p.prefs as Parameters<typeof readPrefs>[0]), nudge, this.now())) return;
    const tag = nudge.need ? `need:${nudge.need.id}` : (nudge.collapse ?? nudge.topic);
    const says =
      standing === 'locked'
        ? { title: nudge.kind === 'needsYou' ? 'Beluga needs you' : 'Something new in Beluga', body: 'Open it and give your password to see what.', tag: 'locked', badge: waiting }
        : { title: clipped(nudge.title, 120), body: clipped(nudge.body, 300), ...(tag ? { tag } : {}), badge: waiting, to: { ...(nudge.topic ? { topic: nudge.topic } : {}), ...(nudge.need ? { need: nudge.need.id } : {}) } };
    const pub = this.publicKey;
    const res = await (this.opts.fetch ?? fetch)(service.href, {
      method: 'POST',
      // Never anywhere else than the service named above.
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: vapid(service, this.key!.secret, pub, this.now()),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(nudge.priority === 'high' ? 24 * 3600 : 6 * 3600),
        urgency: nudge.priority,
        // Newer words about the same thing replace ones that weren't delivered yet.
        ...(tag ? { topic: createHash('sha256').update(tag).digest('base64url').slice(0, 32) } : {}),
      },
      body: new Uint8Array(seal(JSON.stringify(says), p.keys)),
    });
    await res.body?.cancel().catch(() => undefined);
    // The browser took it back (or was removed from the phone).
    if (res.status === 404 || res.status === 410) this.keepOnly((x) => x.endpoint !== p.endpoint);
    else if (!res.ok) this.opts.log?.(`web push: ${service.hostname} answered ${res.status}`);
  }

  /** GET /push: the key to subscribe with. POST /push, from the page itself: this browser's subscription and its switches, or `{off: true}`. */
  route(sessionOf: (req: IncomingMessage) => string | undefined, who: (session: string) => { readonly name: string; readonly os?: string }): WebRoute {
    return async (req, res, url) => {
      if (url.pathname !== '/push') return false;
      if (req.method === 'GET') return json(res, 200, { key: this.publicKey }), true;
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }), true;
      if (!fromOwnPage(req, res)) return true;
      const session = sessionOf(req);
      const asked = Asked.safeParse(parsed(await readBody(req, 8_192)));
      if (!session || !asked.success) return json(res, 400, { error: 'That isn’t a subscription' }), true;
      if ('off' in asked.data) this.keepOnly((p) => p.session !== session);
      else {
        const { subscription, prefs } = asked.data;
        if (!pushService(subscription.endpoint) || Buffer.from(subscription.keys.p256dh, 'base64url').length !== 65 || Buffer.from(subscription.keys.auth, 'base64url').length !== 16) return json(res, 400, { error: 'This browser’s push service isn’t one Beluga knows' }), true;
        const { name, os } = who(session);
        // One browser, one subscription. A Tailscale login's phones share a session: theirs go by address.
        const others = this.phones.filter((p) => p.endpoint !== subscription.endpoint && (p.session !== session || session.includes(':')));
        this.phones = [...others, { ...subscription, session, name: name.slice(0, 80), ...(os ? { os } : {}), ...(prefs ? { prefs } : {}) }].slice(-MAX_PHONES);
        this.save();
      }
      return json(res, 200, { ok: true }), true;
    };
  }

  private save(): void {
    if (!this.key) return void this.publicKey;
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ key: this.key.raw, phones: this.phones }), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

function keyFrom(raw: string): { secret: KeyObject; raw: string; pub: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(raw, 'base64url'));
  const pub = ecdh.getPublicKey();
  const secret = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: raw, x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  return { secret, raw, pub: pub.toString('base64url') };
}

const parsed = (text: string | undefined): unknown => {
  try {
    return JSON.parse(text ?? '') as unknown;
  } catch {
    return undefined;
  }
};
