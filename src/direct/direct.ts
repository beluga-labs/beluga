import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { belugaHome } from '../core/home.js';
import { computerOf, secretOf } from './code.js';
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
  /** It opens Beluga at the start page (docs/web.md): its code comes from there, never from here. */
  page: z.boolean().optional(),
  /** It was removed then: told so when it next asks, so it clears itself. */
  gone: z.number().optional(),
});
type Phone = z.infer<typeof Phone>;
const Stored = z.object({ jwk: z.record(z.string(), z.unknown()), pub: z.string(), phones: z.array(Phone).max(400), expected: z.array(z.unknown()).optional() });
/** A removed one is told for this long. */
const GONE_MS = 90 * DAY_MS;
/** How far a phone's clock may be off, and how long its message counts. */
const FRESH_MS = 15 * 60_000;
/** Connections of one browser at once (its tabs, and the ones it hasn't noticed are dead). */
const MAX_LINES = 6;
/** Calls of one phone at once, and how far apart they may be to be its tabs, not an older try. */
const MAX_CALLS = 3;
const TOGETHER_MS = 20_000;
/** The way around waits this long for the phone to come in, and stays this long after the last one left. */
const COME_MS = 3 * 60_000;
const SPARE_MS = 2 * 60_000;
const BORROW_MS = 3 * 60_000;
/** Codes that are listened for at once: the link on the screen, the one before it, and iPhones' icons. */
const MAX_EXPECTED = 40;
/** Phones at the door by one code: whoever else saw it can't keep you out, nor fill the door for other codes. */
const MAX_NEW = 3;
/** Long enough to find the password. */
const AT_DOOR_MS = 15 * 60_000;
const NEW = 'new:';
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
  /** Where the way around is, once it's open. */
  way?: Extract<Said, { k: 'way' }>;
}

/** Somebody may come by a code (code.ts) until then: what they and this computer seal their first words with. */
const Expected = z.object({ secret: z.string().regex(B64).max(60), until: z.number(), /** Also after this computer's Beluga starts again (an icon's). */ stays: z.boolean().optional() });
type Expected = z.infer<typeof Expected>;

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
  /** When each phone last called, by its own clock. */
  private readonly lastCall = new Map<string, { readonly at: number; readonly heard: number }>();
  /** Where each phone leaves its words, yesterday's, today's and tomorrow's. */
  private topics = new Map<string, Phone | Expected>();
  private expected: readonly Expected[] = [];
  /** By a code, not let in yet: a line of theirs reaches the door alone. */
  private readonly newcomers = new Map<string, Phone & { readonly leaves: NodeJS.Timeout }>();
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
      this.expected = z.array(Expected).max(MAX_EXPECTED).catch([]).parse(kept.expected ?? []);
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
    for (const n of [...this.newcomers.keys()]) this.turnAway(n);
    for (const all of [...this.lines.values()]) for (const l of [...all]) l.end();
    this.closeAround();
  }

  /** Listen for whoever has this word (a code's), until then. It lets them as far as the door, nothing more. */
  async expect(word: string, until: number, stays = false): Promise<void> {
    const secret = await secretOf(word);
    const now = this.now();
    this.expected = [...this.expected.filter((e) => e.until > now && e.secret !== secret), { secret, until, ...(stays ? { stays } : {}) }].slice(-MAX_EXPECTED);
    await this.identity();
    this.save();
    if (this.on) await this.place();
  }
  /** Which computer this is, as a code says it. */
  async id(): Promise<string> {
    return computerOf((await this.identity()).pub);
  }
  /** Meeting points are reached: a code shown now works. */
  ready(ms: number): Promise<boolean> {
    return this.points.ready(ms);
  }
  isNew(session: string): boolean {
    return session.startsWith(NEW);
  }
  /** Its code comes from the start page. */
  byPage(session: string): boolean {
    return this.isNew(session) || this.phones.some((p) => p.session === session && p.page === true);
  }

  /** The one behind this line gave what the door asks for: from now on it's this browser, on the line it's on. */
  async adopt(newcomer: string, session: string): Promise<(DirectWords & { readonly secret: string }) | undefined> {
    const who = this.newcomers.get(newcomer);
    if (!who) return undefined;
    clearTimeout(who.leaves);
    this.newcomers.delete(newcomer);
    const words = await this.know(session, who.key, true);
    const lines = this.lines.get(newcomer);
    this.lines.delete(newcomer);
    if (lines?.size) {
      for (const l of lines) l.session = session;
      this.lines.set(session, lines);
      this.opts.onLine?.(session, true);
    }
    return words;
  }

  /** Whether any browser may come this way. */
  get any(): boolean {
    return this.phones.some((p) => !p.gone) || this.expected.length > 0;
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
  async know(session: string, key: string, page = false): Promise<DirectWords & { readonly secret: string }> {
    if (!B64.test(key) || key.length > 200) throw new Error('That isn’t a key');
    await readPublic(key);
    const phone: Phone = { session, key, secret: toB64(random(32)), at: this.now(), ...(page ? { page, kept: true } : {}) };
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
    const topics = new Map<string, Phone | Expected>();
    this.expected = this.expected.filter((e) => e.until > this.now());
    for (const p of [...this.phones, ...this.expected]) for (const d of [today - 1, today, today + 1]) topics.set(await topicOf(p.secret, 'computer', d), p);
    this.topics = topics;
    if (this.on) this.points.listen([...topics.keys()]);
  }

  private async say(phone: Phone, said: Said): Promise<void> {
    const me = await this.identity();
    const signed = this.isNew(phone.session) ? ({ ...said, key: me.pub } as Said) : said;
    await this.points.leave(await topicOf(phone.secret, 'phone', dayOf(this.now())), await seal(phone.secret, 'phone', me, signed));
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
    const to = this.topics.get(topic);
    if (!to) return;
    const said = await unseal(to.secret, 'computer', 'session' in to ? await readPublic(to.key) : 'own', content);
    if (!said || !this.fresh(said)) return;
    const now = this.now();
    const phone = 'session' in to ? to : this.newcomer(to, said);
    if (!phone) return;
    if (this.isNew(phone.session)) {
      if (said.k === 'offer') return this.offered(phone, said);
    } else if (phone.gone || !this.opts.known(phone.session)) {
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

  /** Who it is that came by a code: the same one as long as its key is. */
  private newcomer(by: Expected, said: Said): Phone | undefined {
    const key = (said as { key?: string }).key ?? '';
    if (by.until <= this.now() || !B64.test(key) || key.length > 200) return undefined;
    const there = [...this.newcomers.values()].find((p) => p.key === key && p.secret === by.secret);
    if (there || said.k !== 'offer') return there;
    // The oldest makes room.
    const [oldest, ...more] = [...this.newcomers.values()].filter((p) => p.secret === by.secret);
    if (oldest && more.length >= MAX_NEW - 1) this.turnAway(oldest.session);
    const session = `${NEW}${toHex(random(8))}`;
    const leaves = setTimeout(() => this.turnAway(session), Math.min(by.until - this.now(), AT_DOOR_MS));
    leaves.unref();
    const phone = { session, key, secret: by.secret, at: this.now(), leaves };
    this.newcomers.set(session, phone);
    return phone;
  }

  /** It came by a code and isn't let in: its place, and its connection, go. */
  private turnAway(newcomer: string): void {
    clearTimeout(this.newcomers.get(newcomer)?.leaves);
    this.newcomers.delete(newcomer);
    this.lastCall.delete(newcomer);
    for (const t of [...this.trying.values()]) if (t.phone.session === newcomer) this.forget(t);
    for (const l of [...(this.lines.get(newcomer) ?? [])]) l.end();
  }

  /** Nobody comes by this word any more: it was used up, or there is a newer one. */
  async unexpect(word: string): Promise<void> {
    const secret = await secretOf(word);
    this.expected = this.expected.filter((e) => e.secret !== secret);
    for (const p of [...this.newcomers.values()]) if (p.secret === secret) this.turnAway(p.session);
    this.save();
    if (this.on) await this.place();
  }

  /** What stands for the code a newcomer came by: its tries count together, whatever key it has each time. */
  codeOf(newcomer: string): string | undefined {
    return this.newcomers.get(newcomer)?.secret.slice(0, 12);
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
    // Meeting points say older calls again when this computer comes back: only the latest of a phone counts (its tabs may call together).
    const last = this.lastCall.get(phone.session);
    // (Not for long: a phone's clock may have been set back.)
    if (last && offer.at < last.at - TOGETHER_MS && this.now() - last.heard < 2 * 60_000) return;
    this.lastCall.set(phone.session, { at: offer.at, heard: this.now() });
    const mine = [...this.trying.values()].filter((t) => t.phone.session === phone.session).sort((a, b) => b.offer.at - a.offer.at);
    for (const [i, old] of mine.entries()) if (i >= MAX_CALLS - 1 || old.offer.at < offer.at - TOGETHER_MS) this.forget(old);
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
            // Given up or turned away meanwhile: nobody's connection stays.
            if (this.trying.get(n) !== t) return pipe.close();
            clearTimeout(t.timer);
            this.trying.delete(n);
            this.arrived(new Line('direct', pipe, phone.session, this.opts.serve, (l) => this.left(l)), phone);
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
    if (this.trying.get(n) !== t) return t.answering?.close();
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

  private left(line: Line): void {
    const { session } = line;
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
    // Asked again: what it was told didn't come through.
    if (t.asked) return void (t.way && (await this.say(t.phone, { ...t.way, n: toHex(random(16)), at: this.now() })));
    t.asked = true;
    clearTimeout(this.around?.spare);
    this.around ??= { way: this.opts.openAround(this.aroundGone) };
    const mine = this.around;
    try {
      const { url } = await mine.way;
      if (this.trying.get(t.n) !== t) return this.maySpare();
      t.way = { k: 'way', n: toHex(random(16)), re: t.n, at: this.now(), url };
      await this.say(t.phone, t.way);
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
        const line = new Line('around', aroundPipe(ws, lanes), t.phone.session, this.opts.serve, (l) => this.left(l));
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
    writeFileSync(tmp, JSON.stringify({ ...this.stored, phones: this.phones, expected: this.expected.filter((e) => e.stays) }), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  private log(err: unknown): void {
    this.opts.log?.(`direct: ${err instanceof Error ? err.message : String(err)}`);
  }
}
