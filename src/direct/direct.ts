import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { belugaHome } from '../core/home.js';
import { Line, aroundOf, aroundPipe } from './line.js';
import type { Dial } from './meeting.js';
import { Points } from './points.js';
import { type Answering, STUN, answerOffer } from './rtc.js';
import { DAY_MS, type Ephemeral, type Identity, Lane, type Said, dayOf, newEphemeral, newIdentity, random, readIdentity, readPublic, seal, toB64, toHex, topicOf, unseal } from './seal.js';

/**
 * Browsers that come straight to this computer (BLG-2007; docs/web.md, "Straight to your computer"). A browser loads
 * Beluga's page once over the public link, and is let in there as ever: a link, and the password. Then it's **known**:
 * it makes a key that never leaves it, and the two agree on a secret, over that page. From then on it finds this
 * computer at a meeting point, they connect to each other, and the tunnel it first came by can close, for good.
 *
 * It is the same browser session as before (web-sessions.ts), so the password, the lock, signing out and removing it work
 * the same: this only says whose a connection is, and the web port's server asks the rest.
 */

const B64 = /^[A-Za-z0-9+/=]+$/;
const Phone = z.object({
  session: z.string().max(64),
  /** Its public key (base64 SPKI). */
  key: z.string().regex(B64).max(200),
  /** What only the two know: where they leave words for each other, and what seals them. */
  secret: z.string().regex(B64).max(60),
  at: z.number(),
  /** It has the page for itself and came straight once: it needs no address of this computer any more. */
  kept: z.boolean().optional(),
  /** It was removed then: told so when it next asks, so it clears itself. */
  gone: z.number().optional(),
});
type Phone = z.infer<typeof Phone>;
const Stored = z.object({ jwk: z.record(z.string(), z.unknown()), pub: z.string(), phones: z.array(Phone).max(400) });
/** A removed one is told for this long. */
const GONE_MS = 90 * DAY_MS;
/** How far a phone's clock may be off, and how long its message counts. */
const FRESH_MS = 15 * 60_000;
/** Connections of one browser at once (its tabs, and the ones it hasn't noticed are dead). */
const MAX_LINES = 6;
/** The way around waits this long for the phone to come in, and stays this long after the last one left. */
const COME_MS = 3 * 60_000;
const SPARE_MS = 2 * 60_000;
const BORROW_MS = 3 * 60_000;
/** How often it looks whether the computer slept or changed its network. */
const WATCH_MS = 8_000;
const networkNow = (): string =>
  Object.entries(networkInterfaces())
    .flatMap(([name, all]) => (all ?? []).filter((a) => !a.internal && a.family === 'IPv4').map((a) => `${name} ${a.address}`))
    .sort()
    .join();

export interface WayAround {
  /** The tunnel's https address. */
  readonly url: string;
  close(): void;
}

export interface DirectOptions {
  readonly file?: string;
  /** Whether this browser is still let in (locked or not). */
  readonly known: (session: string) => boolean;
  /** A connection for the web port's server, known to be this browser's. */
  readonly serve: (stream: Duplex, session: string) => void;
  /** Open a tunnel to the web port, for a phone whose network lets nothing straight through. */
  readonly openAround: (gone: () => void) => Promise<WayAround>;
  /** Its first connection came, or its last one went. */
  readonly onLine?: (session: string, on: boolean) => void;
  readonly points?: () => readonly string[];
  readonly dial?: Dial;
  /** STUN servers; tests: none. */
  readonly ice?: readonly string[];
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

/** One phone's try at connecting: what both said, while it may still need more. */
interface Trying {
  readonly phone: Phone;
  readonly offer: Extract<Said, { k: 'offer' }>;
  readonly n: string;
  readonly eph: Ephemeral;
  answering?: Answering;
  readonly timer: NodeJS.Timeout;
  /** What it was answered: said again when it repeats itself. */
  answer?: Extract<Said, { k: 'answer' }>;
  asked?: boolean;
}

/** What a browser is told when it becomes known, and again at each visit: where to look for this computer. */
export interface DirectWords {
  readonly computer: string;
  readonly points: readonly string[];
  readonly ice: readonly string[];
}

export class Direct {
  private readonly file: string;
  private readonly now: () => number;
  private readonly points: Points;
  private phones: readonly Phone[] = [];
  private me?: Promise<Identity>;
  private stored?: { readonly jwk: JsonWebKey; readonly pub: string };
  private readonly lines = new Map<string, Set<Line>>();
  private readonly trying = new Map<string, Trying>();
  private readonly seen = new Map<string, number>();
  private called = new Set<string>();
  /** Where each phone leaves its words, yesterday's, today's and tomorrow's. */
  private topics = new Map<string, Phone>();
  private day?: NodeJS.Timeout;
  private watch?: NodeJS.Timeout;
  private looked?: { readonly at: number; readonly net: string };
  private aroundAt?: string;
  private borrowed?: { readonly until: number; readonly pages: ReadonlySet<string> };
  private around?: { readonly way: Promise<WayAround>; spare?: NodeJS.Timeout };
  private on = false;

  constructor(private readonly opts: DirectOptions) {
    this.file = opts.file ?? path.join(belugaHome(), 'web-direct.json');
    this.now = opts.now ?? Date.now;
    this.points = new Points({ heard: (topic, content) => void this.hear(topic, content).catch((err: unknown) => this.log(err)), ...(opts.points ? { first: opts.points } : {}), ...(opts.dial ? { dial: opts.dial } : {}), ...(opts.log ? { log: opts.log } : {}) });
    try {
      const kept = Stored.parse(JSON.parse(readFileSync(this.file, 'utf8')));
      this.stored = { jwk: kept.jwk as JsonWebKey, pub: kept.pub };
      this.phones = kept.phones;
    } catch {
      // No browser came this way yet.
    }
  }

  /** Listen for the phones it knows. Nothing goes out while it knows none. */
  async start(): Promise<void> {
    const was = this.on;
    this.on = true;
    await this.place();
    clearInterval(this.day);
    this.day = setInterval(() => void this.place(), 60 * 60_000);
    this.day.unref();
    clearInterval(this.watch);
    this.watch = setInterval(() => this.look(), WATCH_MS);
    this.watch.unref();
    if (!was) void this.sayHere();
  }

  /** It slept, or is on another network: its meeting points are dead, though nothing says so. */
  private look(): void {
    const was = this.looked;
    this.looked = { at: Date.now(), net: networkNow() };
    if (!was || (this.looked.at - was.at <= 4 * WATCH_MS && this.looked.net === was.net)) return;
    this.points.again();
    void this.sayHere();
  }

  /** It's back: said once to each phone that isn't connected, so none has to keep calling. */
  private async sayHere(): Promise<void> {
    if (!(await this.points.ready(20_000))) return;
    // A moment for the others to be there too: a phone listens at one or two of them.
    await new Promise((r) => setTimeout(r, 1_500));
    for (const p of this.phones) if (this.on && !p.gone && !this.lines.has(p.session)) await this.say(p, { k: 'here', n: toHex(random(16)), at: this.now() }).catch((err: unknown) => this.log(err));
  }

  stop(): void {
    this.on = false;
    clearInterval(this.day);
    clearInterval(this.watch);
    this.points.stop();
    for (const t of this.trying.values()) this.forget(t);
    for (const all of [...this.lines.values()]) for (const l of [...all]) l.end();
    this.closeAround();
  }

  /** Whether any browser may come this way. */
  get any(): boolean {
    return this.phones.some((p) => !p.gone);
  }
  isKnown(session: string): boolean {
    return this.phones.some((p) => p.session === session && !p.gone);
  }
  /** It finds this computer by itself. */
  findsUs(session: string): boolean {
    return this.phones.some((p) => p.session === session && p.kept === true && !p.gone);
  }
  /** The browser says it has all it needs to start without an address. */
  settled(session: string): void {
    if (!this.isKnown(session) || this.findsUs(session)) return;
    this.phones = this.phones.map((p) => (p.session === session ? { ...p, kept: true } : p));
    this.save();
  }
  isOn(session: string): boolean {
    return this.lines.has(session);
  }

  async words(): Promise<DirectWords> {
    return { computer: (await this.identity()).pub, points: this.points.working, ice: this.opts.ice ?? STUN };
  }

  /** This browser, let in just now over its page, may come straight from now on. Its key is its own; the secret is new. */
  async know(session: string, key: string): Promise<DirectWords & { readonly secret: string }> {
    if (!B64.test(key) || key.length > 200) throw new Error('That isn’t a key');
    await readPublic(key);
    const phone: Phone = { session, key, secret: toB64(random(32)), at: this.now() };
    this.phones = [...this.phones.filter((p) => p.session !== session), phone];
    await this.identity();
    this.save();
    if (this.on) await this.place();
    await this.points.ready(6_000);
    return { ...(await this.words()), secret: phone.secret };
  }

  /** Browsers that were removed or signed out: cut off now, and told when they ask. One that only locked stays connected, at the door. */
  sweep(): void {
    const now = this.now();
    const next = this.phones.filter((p) => !p.gone || now - p.gone < GONE_MS).map((p) => (p.gone || this.opts.known(p.session) ? p : { ...p, gone: now }));
    const newly = next.filter((p) => p.gone === now);
    for (const p of newly) {
      for (const line of [...(this.lines.get(p.session) ?? [])]) {
        line.tell('gone');
        setTimeout(() => line.end(), 500).unref();
      }
      for (const t of this.trying.values()) if (t.phone.session === p.session) this.forget(t);
    }
    if (next.length === this.phones.length && !newly.length) return;
    this.phones = next;
    this.save();
    void this.place();
  }

  // ---- finding each other

  private identity(): Promise<Identity> {
    return (this.me ??= (async () => {
      if (!this.stored) {
        const made = await newIdentity(true);
        this.stored = { jwk: await crypto.subtle.exportKey('jwk', made.key), pub: made.pub };
      }
      return readIdentity(this.stored.jwk, this.stored.pub);
    })());
  }

  private async place(): Promise<void> {
    const today = dayOf(this.now());
    const topics = new Map<string, Phone>();
    for (const p of this.phones) for (const d of [today - 1, today, today + 1]) topics.set(await topicOf(p.secret, 'computer', d), p);
    this.topics = topics;
    if (this.on) this.points.listen([...topics.keys()]);
  }

  private async say(phone: Phone, said: Said): Promise<void> {
    await this.points.leave(await topicOf(phone.secret, 'phone', dayOf(this.now())), await seal(phone.secret, 'phone', await this.identity(), said));
  }

  /** The same word comes by every meeting point: heard once. */
  private fresh(said: Said): boolean {
    const now = this.now();
    for (const [n, at] of this.seen) if (now - at > 2 * FRESH_MS) this.seen.delete(n);
    if (!/^[0-9a-f]{32}$/.test(said.n) || this.seen.has(said.n) || Math.abs(now - said.at) > FRESH_MS) return false;
    this.seen.set(said.n, now);
    return true;
  }

  private async hear(topic: string, content: string): Promise<void> {
    const phone = this.topics.get(topic);
    if (!phone) return;
    const said = await unseal(phone.secret, 'computer', await readPublic(phone.key), content);
    if (!said || !this.fresh(said)) return;
    const now = this.now();
    if (phone.gone || !this.opts.known(phone.session)) {
      this.sweep();
      return void (said.k === 'offer' && (await this.say(phone, { k: 'gone', n: toHex(random(16)), call: said.call, at: now })));
    }
    if (said.k === 'offer') return this.offered(phone, said);
    const t = this.trying.get('re' in said ? said.re : '');
    if (!t || t.phone.session !== phone.session) return;
    if (said.k === 'more' && said.from === 'phone') t.answering?.more(said.cands.slice(0, 40));
    if (said.k === 'around') {
      // Said at once: silence means this computer isn't the one that answered any more (it started again).
      void this.say(t.phone, { k: 'soon', n: toHex(random(16)), re: t.n, at: now }).catch((err: unknown) => this.log(err));
      await this.goAround(t);
    }
  }

  private async offered(phone: Phone, offer: Extract<Said, { k: 'offer' }>): Promise<void> {
    if (!/^[0-9a-f]{32}$/.test(offer.call)) return;
    // It didn't hear the answer yet, or a meeting point says an old call again: one try has one answer.
    const same = [...this.trying.values()].find((t) => t.phone.session === phone.session && t.offer.call === offer.call);
    if (same) return void (same.answer && (await this.say(phone, { ...same.answer, n: toHex(random(16)), at: this.now() })));
    // It was over already, or never came to anything.
    if (this.called.has(offer.call)) return;
    this.called.add(offer.call);
    if (this.called.size > 500) this.called = new Set([...this.called].slice(-250));
    // A phone that dials again gave up on its last try.
    for (const old of [...this.trying.values()]) if (old.phone.session === phone.session && this.now() - old.offer.at > 20_000) this.forget(old);
    if (this.trying.size >= 40) return;
    const n = toHex(random(16));
    const eph = await newEphemeral();
    const t: Trying = { phone, offer, n, eph, timer: setTimeout(() => this.forget(t), COME_MS) };
    t.timer.unref();
    this.trying.set(n, t);
    const early: { c: string; m: string }[] = [];
    let told = false;
    const late = (cands: readonly { c: string; m: string }[]): void => void this.say(phone, { k: 'more', n: toHex(random(16)), re: n, at: this.now(), from: 'computer', cands }).catch((err: unknown) => this.log(err));
    try {
      t.answering = await answerOffer(
        offer.sdp,
        {
          open: (pipe) => {
            clearTimeout(t.timer);
            this.trying.delete(n);
            this.arrived(new Line('direct', pipe, phone.session, this.opts.serve, (l) => this.left(phone.session, l)), phone);
          },
          late: (cands) => void (told ? late(cands) : early.push(...cands)),
          failed: () => undefined,
        },
        this.opts.ice,
      );
    } catch (err) {
      // No WebRTC here, or an offer it can't read: the way around is left.
      this.log(err);
    }
    t.answer = { k: 'answer', n: toHex(random(16)), call: offer.call, id: n, at: this.now(), sdp: t.answering?.sdp ?? '', eph: eph.pub };
    await this.say(phone, t.answer);
    told = true;
    if (early.length) late(early);
    if (offer.around || !t.answering) await this.goAround(t);
  }

  private forget(t: Trying): void {
    clearTimeout(t.timer);
    this.trying.delete(t.n);
    t.answering?.close();
    this.maySpare();
  }

  private arrived(line: Line, phone: Phone): void {
    const all = this.lines.get(phone.session) ?? new Set<Line>();
    const first = all.size === 0;
    this.lines.set(phone.session, all.add(line));
    for (const old of [...all].slice(0, Math.max(0, all.size - MAX_LINES))) old.end();
    this.opts.log?.(`direct: ${phone.session} connected (${line.way === 'direct' ? 'straight' : 'the way around'})`);
    if (first) this.opts.onLine?.(phone.session, true);
  }

  private left(session: string, line: Line): void {
    const all = this.lines.get(session);
    all?.delete(line);
    if (all && !all.size) {
      this.lines.delete(session);
      this.opts.onLine?.(session, false);
    }
    if (line.way === 'around') this.maySpare();
  }

  // ---- the way around

  private async goAround(t: Trying): Promise<void> {
    if (t.asked) return;
    t.asked = true;
    clearTimeout(this.around?.spare);
    this.around ??= { way: this.opts.openAround(this.aroundGone) };
    const mine = this.around;
    try {
      const { url } = await mine.way;
      if (this.trying.get(t.n) !== t) return this.maySpare();
      await this.say(t.phone, { k: 'way', n: toHex(random(16)), re: t.n, at: this.now(), url });
    } catch (err) {
      if (this.around === mine) this.around = undefined;
      t.asked = false;
      this.log(err);
    }
  }

  /**
   * A way in for a plugin's frames (daemon/web-plugins.ts): they have no origin, so neither the phone's own copy nor its
   * connection reaches them. It's theirs alone, and lasts `BORROW_MS` unless asked for again. `page`: whose frames may show there.
   */
  async borrow(page: string): Promise<string> {
    this.borrowed = { until: this.now() + BORROW_MS, pages: new Set([...(this.borrowed && this.borrowed.until > this.now() ? this.borrowed.pages : []), page]) };
    clearTimeout(this.around?.spare);
    this.around ??= { way: this.opts.openAround(this.aroundGone) };
    const mine = this.around;
    try {
      const { url } = await mine.way;
      this.aroundAt = new URL(url).host;
      return url;
    } catch (err) {
      if (this.around === mine) this.around = undefined;
      throw err;
    } finally {
      this.maySpare();
    }
  }

  /** It closed by itself, or whoever opened it closed it: the next one who needs it gets a new one. */
  private readonly aroundGone = (): void => this.closeAround();

  /** Who may frame what is asked for at this host: pages that borrowed it. undefined: it isn't ours, or nobody did. */
  framesAt(host: string | undefined): string | undefined {
    return this.around && host && host === this.aroundAt && this.borrowed && this.borrowed.until > this.now() ? [...this.borrowed.pages].join(' ') : undefined;
  }

  /**
   * A socket at /around/<number>: the tunnel sees that address, so whoever comes is nobody until their first message is
   * one only this phone can have sealed. The keys are new for each try and serve one connection.
   */
  async takeAround(req: IncomingMessage, accept: () => Promise<WebSocket>): Promise<boolean> {
    const t = this.trying.get(aroundOf(req) ?? '');
    if (!t?.asked) return false;
    const lanes = await Lane.pair(t.eph, t.offer.eph, t.offer.call, t.n, 'computer');
    const ws = await accept();
    const late = setTimeout(() => ws.terminate(), 15_000);
    ws.on('error', () => undefined);
    ws.once('message', (data: Buffer, binary) => {
      void (async () => {
        if (!binary) throw new Error('not sealed');
        await lanes.in.open(new Uint8Array(data));
        if (this.trying.get(t.n) !== t) throw new Error('too late');
        this.trying.delete(t.n);
        clearTimeout(t.timer);
        clearTimeout(late);
        t.answering?.close();
        const line = new Line('around', aroundPipe(ws, lanes), t.phone.session, this.opts.serve, (l) => this.left(t.phone.session, l));
        this.arrived(line, t.phone);
        // It says nothing more before it hears this.
        line.tell('pong');
      })().catch(() => ws.terminate());
    });
    return true;
  }

  /** Nobody needs the tunnel any more: it closes a little later. */
  private maySpare(): void {
    if (!this.around) return;
    const used = [...this.trying.values()].some((t) => t.asked) || [...this.lines.values()].some((all) => [...all].some((l) => l.way === 'around'));
    clearTimeout(this.around.spare);
    if (used) return;
    const lent = Math.max(0, (this.borrowed?.until ?? 0) - this.now());
    this.around.spare = setTimeout(() => this.closeAround(), Math.max(SPARE_MS, lent));
    this.around.spare.unref();
  }

  private closeAround(): void {
    const was = this.around;
    this.around = undefined;
    this.aroundAt = undefined;
    this.borrowed = undefined;
    clearTimeout(was?.spare);
    void was?.way.then((w) => w.close(), () => undefined);
  }

  private save(): void {
    if (!this.stored) return;
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...this.stored, phones: this.phones }), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  private log(err: unknown): void {
    this.opts.log?.(`direct: ${err instanceof Error ? err.message : String(err)}`);
  }
}
