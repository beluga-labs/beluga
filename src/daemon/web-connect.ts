import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { belugaHome } from '../core/home.js';
import { DownloadFailed, TunnelBusy, online } from '../net/tunnel.js';
import { type PhoneView, type StepView, type WayStep, type WayView, type WebConnectState, hasHome } from '../shared/web-connect.js';
import type { AwayWhy } from '../shared/web-connect-words.js';
import type { JoinLink, WebSessionInfo } from './web-sessions.js';

/**
 * Connect a Phone in its browser (docs/web.md): one run from "a way in is being opened" to "Beluga is on its Home
 * Screen". It lives here, so a closed card or a reloaded window changes nothing; every screen only shows it
 * (`webConnect` in the shared state, without the link or anything else that lets someone in). What doesn't work is
 * tried again by itself. The way in it opened closes by itself once nobody depends on it.
 *
 * Opening a way in on its own (Settings › Web access) tells its steps here too.
 */

/** What a direct connection to this computer tells (src/direct): a browser of ours has one now, or lost it. */
export interface DirectEvents {
  onDirect(session: string, state: 'up' | 'down'): void;
}

/** `page`: the start page, where nothing has to be opened (docs/web.md). */
export type PhoneWay = 'page' | 'public' | 'funnel';

/** What it needs of the web port (web-access.ts). */
export interface ConnectWays {
  /** Open a way in from anywhere, or keep the one there is: which one it is. Rejects when it didn't open. */
  open(): Promise<PhoneWay>;
  /** A one-time link under it. */
  link(via: PhoneWay): JoinLink;
  /** The way in is there for phones only (nobody turned it on in Settings): it may be closed by itself. */
  forPhones(): boolean;
  close(): void;
  /** This browser is still let in. */
  knows(session: string): boolean;
  /** Your phones' browsers that are let in, whichever way they came. */
  phones(): readonly string[];
  /** It has found this computer by itself before (a direct connection), and needs no way in. */
  findsUs(session: string): boolean;
}

export interface WebConnectOptions {
  readonly ways: ConnectWays;
  readonly publish?: (state: WebConnectState) => void;
  readonly now?: () => number;
  readonly online?: () => Promise<boolean>;
  /** How long until the next try after this many that didn't work. */
  readonly waitMs?: (tries: number) => number;
  readonly file?: string;
  readonly log?: (line: string) => void;
}

const MIN = 60_000;
/** A link is made new this long before its time is up, so the code on the screen always works. */
const RENEW_BEFORE_MS = MIN;
/** Nobody scanned it for this long: it stops, and the way in closes. */
const NOBODY_MS = 30 * MIN;
/** An iPhone's app on the Home Screen starts with nothing (its storage is its own), so the way in waits this long for its first opening. */
const HOME_WAIT_MS = 60 * MIN;
/** Android makes the installed app out of this address (Google's service may look there for its icon), so it stays while you tap Install. */
const INSTALL_WAIT_MS = 10 * MIN;
const LOOK_EVERY_MS = 15_000;
const OFFLINE_LOOK_MS = 3_000;
const BUSY_MS = MIN;
const BUSY_MAX_MS = 5 * MIN;
const defaultWait = (tries: number): number => Math.min(30_000, 3_000 * 2 ** Math.min(tries - 1, 4));

/** How long each step takes where nobody knows yet. */
const USUAL_MS: Readonly<Record<WayStep, number>> = { tool: 12_000, tunnel: 7_000, name: 10_000, serve: 3_000 };
const KEPT_TIMES = 5;
const Times = z.record(z.enum(['tool', 'tunnel', 'name', 'serve']), z.array(z.number().min(0)).max(KEPT_TIMES)).or(z.object({}));
export const connectTimesPath = (): string => path.join(belugaHome(), 'web-connect-times.json');

/** What the last runs took, step by step, to say how long this one will. */
class Usual {
  private times: Partial<Record<WayStep, readonly number[]>> = {};
  constructor(private readonly file: string) {
    try {
      this.times = Times.parse(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      // None yet.
    }
  }
  of(step: WayStep): number {
    const took = [...(this.times[step] ?? [])].sort((a, b) => a - b);
    return took[Math.floor(took.length / 2)] ?? USUAL_MS[step];
  }
  took(step: WayStep, ms: number): void {
    this.times = { ...this.times, [step]: [...(this.times[step] ?? []), Math.round(ms)].slice(-KEPT_TIMES) };
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.times), { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      // Only how long it says next time.
    }
  }
}

interface Run {
  readonly view: PhoneView;
  readonly via?: PhoneWay;
  readonly link?: JoinLink;
  /** The browser it let in. */
  readonly session?: string;
}

export class WebConnect implements DirectEvents {
  private way?: WayView;
  private run?: Run;
  /** Cuts a wait for the next try short. */
  private wake?: () => void;
  private timer?: NodeJS.Timeout;
  /** Browsers that came through the way in for phones since it opened: it stays for those that have no other way. */
  private readonly through = new Set<string>();
  /** The way in was opened by this run of Beluga: whoever needs it came through it since. */
  private fresh = false;
  private readonly direct = new Set<string>();
  /** iPhones whose app on the Home Screen hasn't opened yet, and until when the way in waits for it. */
  private readonly homeless = new Map<string, number>();
  private readonly usual: Usual;
  private readonly now: () => number;

  constructor(private readonly opts: WebConnectOptions) {
    this.now = opts.now ?? Date.now;
    this.usual = new Usual(opts.file ?? connectTimesPath());
  }

  get state(): WebConnectState {
    return { ...(this.way ? { way: this.way } : {}), ...(this.run ? { phone: this.run.view } : {}) };
  }
  private publish(): void {
    this.opts.publish?.(this.state);
  }

  // ---- a way in, step by step

  /** Something of it began (or goes on: `bytes`). Nothing is said when nobody is opening one (a tunnel that comes back by itself). */
  step(step: WayStep, bytes?: number): void {
    if (!this.way) return;
    const now = this.now();
    const { steps } = this.way;
    const last = steps.at(-1);
    const next = last?.step === step && !last.endedAt ? steps : [...steps.filter((s) => s.step !== step).map((s) => this.ended(s, now)), { step, startedAt: now, usualMs: this.usual.of(step) }];
    this.way = { way: this.way.way, steps: next, ...(this.way.tries ? { tries: this.way.tries } : {}), ...(bytes ? { bytes } : this.way.bytes ? { bytes: this.way.bytes } : {}) };
    this.publish();
  }
  private ended(s: StepView, now: number): StepView {
    if (s.endedAt) return s;
    this.usual.took(s.step, now - s.startedAt);
    return { ...s, endedAt: now };
  }

  /** Open a way in, showing its steps. What doesn't work is tried again, `tries` times in all, each wait said. */
  async opening<T>(way: WayView['way'], work: () => Promise<T>, tries: number, wanted: () => boolean = () => true): Promise<T> {
    for (let failed = 0; ; ) {
      this.way = { way, steps: [], ...(failed ? { tries: failed + 1 } : {}) };
      this.publish();
      try {
        const done = await work();
        this.way = this.way && { way, steps: this.way.steps.map((s) => this.ended(s, this.now())), ...(this.way.bytes ? { bytes: this.way.bytes } : {}) };
        return done;
      } catch (err) {
        failed++;
        this.opts.log?.(`web: a way in didn't open (${failed}): ${err instanceof Error ? err.message : String(err)}`);
        if (failed >= tries || !wanted()) {
          this.way = undefined;
          this.publish();
          throw err;
        }
        await this.pause(err, failed);
        if (!wanted()) {
          this.way = undefined;
          this.publish();
          throw err;
        }
      }
    }
  }
  /** It's open, or given up: its steps are no news any more. */
  opened(): void {
    this.way = undefined;
    this.publish();
  }

  private async pause(err: unknown, tries: number): Promise<void> {
    const there = this.opts.online ?? online;
    const why: AwayWhy = !(await there()) ? 'offline' : err instanceof DownloadFailed ? 'download' : err instanceof TunnelBusy ? 'busy' : 'slow';
    const ms = why === 'offline' ? OFFLINE_LOOK_MS : why === 'busy' ? Math.min(BUSY_MS * tries, BUSY_MAX_MS) : (this.opts.waitMs ?? defaultWait)(tries);
    if (this.way) this.way = { ...this.way, steps: this.way.steps.filter((s) => s.endedAt), trouble: { why, tries, nextAt: this.now() + ms } };
    this.publish();
    do await this.sleep(ms);
    while (why === 'offline' && this.way && !(await there()));
  }
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  // ---- a phone

  /** One button: opens the way in, then shows a code that always works, and follows the phone. Goes on with the run there is. */
  start(): PhoneView {
    if (this.run && this.run.view.at !== 'done') return this.run.view;
    const now = this.now();
    const view: PhoneView = { id: randomBytes(6).toString('hex'), at: 'way', startedAt: now, since: now, link: 0 };
    this.run = { view };
    this.publish();
    this.watch();
    void this.open(view.id);
    return view;
  }

  private watch(): void {
    this.timer ??= setInterval(() => this.look(), LOOK_EVERY_MS);
    this.timer.unref?.();
  }

  private async open(id: string): Promise<void> {
    const wanted = (): boolean => this.run?.view.id === id;
    try {
      const via = await this.opening('public', () => this.opts.ways.open(), Number.POSITIVE_INFINITY, wanted);
      if (!wanted()) return this.maybeClose();
      // Nothing was opened: no steps to show.
      if (via === 'page') this.way = undefined;
      this.run = { ...this.run!, via, view: { ...this.run!.view, via } };
      this.newLink('ready');
    } catch {
      // Stopped meanwhile.
    }
  }

  private newLink(at: 'ready' | undefined): void {
    if (!this.run?.via) return;
    const { view, via } = this.run;
    const now = this.now();
    this.run = { ...this.run, link: this.opts.ways.link(via), view: { ...view, link: view.link + 1, ...(at ? { at, since: view.at === at ? view.since : now } : {}) } };
    this.publish();
  }

  /** The link its code holds now; only for who may let browsers in. */
  link(): JoinLink | undefined {
    return this.run?.view.at === 'ready' || this.run?.view.at === 'password' ? this.run.link : undefined;
  }

  /** Try now instead of later, take a new link, or start over after the last one. */
  again(): PhoneView {
    if (this.way?.trouble) this.wake?.();
    else if (this.run?.view.at === 'ready') this.newLink('ready');
    return this.start();
  }

  /** The card was closed for good: what was opened for it closes when nobody came in, or needs it. */
  stop(): void {
    this.run = undefined;
    this.way = undefined;
    this.wake?.();
    this.publish();
    this.maybeClose();
  }

  private at(at: PhoneView['at'], more: Partial<PhoneView> = {}): void {
    if (!this.run) return;
    this.run = { ...this.run, view: { ...this.run.view, ...more, at, ...(this.run.view.at === at ? {} : { since: this.now() }) } };
    if (at === 'in' || at === 'done') this.way = undefined;
    this.publish();
  }

  /** A join link was used (web-join.ts): the password is asked for, was wrong, or too often. */
  onLink(what: 'asked' | 'wrong' | 'spent', os: string): void {
    const view = this.run?.view;
    if (!view || (view.at !== 'ready' && view.at !== 'password')) return;
    if (what === 'spent') return this.newLink('ready');
    this.at('password', { os, ...(what === 'wrong' ? { wrong: (view.wrong ?? 0) + 1 } : {}) });
  }

  /** A browser was let in by a link. */
  onIn(browser: WebSessionInfo): void {
    const findsUs = this.opts.ways.findsUs(browser.id);
    if (hasHome(browser.os) && !findsUs) {
      this.homeless.set(browser.id, this.now() + (browser.os === 'Android' ? INSTALL_WAIT_MS : HOME_WAIT_MS));
      this.watch();
    }
    const view = this.run?.view;
    if (!view || (view.at !== 'ready' && view.at !== 'password')) return;
    this.run = { ...this.run!, session: browser.id };
    this.at(hasHome(browser.os) ? 'in' : 'done', { os: browser.os, ...(findsUs ? { direct: true as const } : {}) });
  }

  /** Beluga was opened from its Home Screen. `app`: the icon's own sign-in there, which has yet to find this computer by itself. */
  onHome(session: string, app = session): void {
    this.through.add(app);
    this.homeless.delete(session);
    if (this.run?.session === session && this.run.view.at === 'in') this.at('done', { home: true });
    this.maybeClose();
  }

  /** It came through the way in for phones. */
  sawThrough(session: string): void {
    this.through.add(session);
  }

  onDirect(session: string, state: 'up' | 'down'): void {
    // Once it had one it finds this computer by itself: a drop needs no way in from here.
    if (state === 'up') this.direct.add(session);
    if (this.run?.session === session) {
      const { direct: _, ...view } = this.run.view;
      this.run = { ...this.run, view: { ...view, ...(state === 'up' ? { direct: true as const } : {}) } };
      this.publish();
    }
    this.maybeClose();
  }

  private look(): void {
    const now = this.now();
    const run = this.run;
    if (run) {
      const { at, since } = run.view;
      if (at === 'ready' && now - since > NOBODY_MS) return this.stop();
      if (run.link && at === 'ready' && run.link.expiresAt - now < RENEW_BEFORE_MS) this.newLink('ready');
      // The password wasn't typed while its link lived.
      else if (run.link && at === 'password' && run.link.expiresAt <= now) this.newLink('ready');
    }
    for (const [session, until] of this.homeless) if (until <= now || !this.opts.ways.knows(session)) this.homeless.delete(session);
    this.maybeClose();
    if (this.run || this.homeless.size) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Close the way in that was opened for a phone, once nobody would miss it. */
  private maybeClose(): void {
    if (!this.opts.ways.forPhones()) return;
    const at = this.run?.view.at;
    if (at === 'way' || at === 'ready' || at === 'password') return;
    if (this.needed()) return;
    this.opts.log?.('web: the way in for phones closed: nobody needs it');
    this.forgetWay();
    this.opts.ways.close();
  }
  /** Somebody who is let in has no other way here. After a restart nobody has come yet, so each of your phones counts. */
  needed(): boolean {
    const { ways } = this.opts;
    if ([...this.homeless].some(([session, until]) => until > this.now() && ways.knows(session))) return true;
    return [...new Set([...this.through, ...(this.fresh ? [] : ways.phones())])].some((s) => ways.knows(s) && !this.direct.has(s) && !ways.findsUs(s));
  }
  /** A way in for phones was opened now; or it's gone, or somebody's own from now on. */
  forgetWay(fresh = false): void {
    this.fresh = fresh;
    this.through.clear();
  }

  /** Beluga stops. */
  close(): void {
    this.run = undefined;
    this.way = undefined;
    this.wake?.();
    clearInterval(this.timer);
  }
}
