import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { vncPassword, xvncArgs } from '../../machines/desktop/model.js';
import type { Running } from '../../machines/desktop/desktop.js';
import type { ChromeScreen, ChromeView } from '../../shared/factory-chrome.js';
import type { HomeOwner, MemberHome, MemberHomes } from '../member-home.js';
import { BROWSERS, MANAGERS, POLICY_FILE, chromeArgs, helperFiles, mostAtOnce } from './model.js';

/**
 * The Chromes on a factory: one for each member who set theirs up, and the factory's own. Each has a
 * screen of its own (Xvnc on the loopback, a new password at each start) that only its owner opens, a
 * profile in its owner's home, and its own way to Claude (chrome/model.ts socketsOf). One starts when its
 * owner opens it or their work needs it, and stops when neither did for a while. Everything it does to
 * the computer goes through ChromePorts.
 */

const IDLE_MS = 10 * 60_000;
/** Somebody looks at its screen, or a step used it, this recently: it isn't stopped to make room. */
const BUSY_MS = 2 * 60_000;
/** From its start until its extension answers. */
const CONNECT_MS = 25_000;
const LOOK_MS = 400;
/** What it may take to close. */
const CLOSE_MS = 4_000;
/** A look at which account it is signed in to opens Claude Code for a moment: not more often. */
const ACCOUNT_EVERY_MS = 8_000;

export interface ChromePorts {
  /** Its program's path, or undefined. */
  readonly find: (program: string) => string | undefined;
  readonly exists: (file: string) => boolean;
  readonly claude: () => string | undefined;
  readonly freePort: () => Promise<number>;
  /** The password file in this folder. */
  readonly writePasswords: (dir: string, full: string, viewOnly: string) => Promise<string>;
  readonly startXvnc: (args: readonly string[]) => Running;
  readonly startOn: (program: string, args: readonly string[], display: string, home: string) => Running;
  readonly waitForPort: (port: number) => Promise<void>;
  /** The ids of the extensions that answer for this owner now. */
  readonly ids: (owner: HomeOwner) => Promise<readonly string[]>;
  /** The browsers connected to the Claude account this owner's work runs with there; `none`: they have no such account there. */
  readonly account: (owner: HomeOwner) => Promise<readonly string[] | 'none'>;
  readonly random: (n: number) => Uint8Array;
  readonly totalMemory: () => number;
  readonly linux: boolean;
  readonly now: () => number;
  readonly changed: () => void;
}

const Kept = z.object({ since: z.number(), /** When it was last seen signed in to the right account. */ readyAt: z.number().optional() });

interface On {
  readonly xvnc: Running;
  readonly chrome: Running;
  readonly port: number;
  readonly password: string;
  used: number;
  seen: number;
  lookedAt: number;
  id?: string;
  over: boolean;
}

export class Chromes {
  private readonly on = new Map<HomeOwner, On>();
  private readonly starting = new Map<HomeOwner, Promise<On>>();
  private readonly closing = new Map<HomeOwner, Promise<void>>();
  private readonly problems = new Map<HomeOwner, string>();
  private readonly looking = new Map<HomeOwner, Promise<void>>();

  constructor(
    private readonly homes: MemberHomes,
    private readonly ports: ChromePorts,
  ) {}

  /** What isn't installed, in words. */
  missing(): string[] {
    const { find, exists } = this.ports;
    return [...(BROWSERS.some(find) ? [] : ['Google Chrome']), ...(find('Xvnc') && find('vncpasswd') ? [] : ['TigerVNC']), ...(MANAGERS.some(find) ? [] : ['a window manager']), ...(exists(POLICY_FILE) ? [] : ['the Claude extension'])];
  }

  cant(): string | undefined {
    return this.ports.linux ? undefined : 'Only a factory on Linux can have a Chrome for each person';
  }

  isSetUp = (owner: HomeOwner): boolean => this.kept(owner) !== undefined;
  isOn = (owner: HomeOwner): boolean => this.on.has(owner);

  view(owner: HomeOwner): ChromeView {
    if (this.cant() || this.missing().length) return { state: 'missing' };
    const kept = this.kept(owner);
    if (!kept) return { state: 'new' };
    if (this.starting.has(owner)) return { state: 'starting' };
    const why = this.problems.get(owner);
    const on = this.on.has(owner);
    if (why && !on) return { state: 'failed', why };
    return { state: kept.readyAt === undefined ? 'sign-in' : 'ready', ...(on ? { on } : {}), ...(why ? { why } : {}) };
  }

  /** Its owner looks at it: started when it is off. The screen's port and password are for them alone (service.ts asks who they are). */
  async open(owner: HomeOwner): Promise<ChromeScreen> {
    const on = await this.start(owner);
    on.seen = this.ports.now();
    return { port: on.port, password: on.password };
  }

  /** Its owner still looks. While it isn't signed in, that is looked at now and then, so the app goes on by itself. */
  watching(owner: HomeOwner): void {
    const on = this.on.get(owner);
    if (!on) return;
    on.seen = this.ports.now();
    if (this.kept(owner)?.readyAt === undefined) void this.checkAccount(owner).catch(() => undefined);
  }

  /** The ids of this owner's Chrome that answer now; nobody else's, ever. */
  async ids(owner: HomeOwner): Promise<readonly string[]> {
    const on = this.on.get(owner);
    if (!on) return [];
    on.used = this.ports.now();
    return this.ports.ids(owner);
  }

  /** Their work needs it now. → why it can't be used, for the agent. */
  async wake(owner: HomeOwner): Promise<string | undefined> {
    const kept = this.kept(owner);
    if (!kept) return 'they have not set up a Chrome here';
    try {
      const on = await this.start(owner);
      on.used = this.ports.now();
      if (!(await this.connected(owner))) return 'their Chrome here started, but the Claude extension in it doesn’t answer';
    } catch (err) {
      return `their Chrome here didn’t start: ${words(err)}`;
    }
    return undefined;
  }

  /** Whether it is signed in to the account its owner's work uses there. Looked at with Claude Code itself: no model runs. */
  checkAccount(owner: HomeOwner, force = false): Promise<void> {
    const going = this.looking.get(owner);
    if (going) return going;
    const on = this.on.get(owner);
    const now = this.ports.now();
    if (!on || (!force && now - on.lookedAt < ACCOUNT_EVERY_MS)) return Promise.resolve();
    on.lookedAt = now;
    const work = (async (): Promise<void> => {
      const here = await this.ports.ids(owner);
      if (!here.length) return;
      const there = await this.ports.account(owner);
      const kept = this.kept(owner);
      if (!kept) return;
      const was = this.view(owner);
      if (there === 'none') this.problems.set(owner, 'Sign in to your own Claude on this factory first');
      else this.problems.delete(owner);
      const ok = there !== 'none' && here.some((id) => there.includes(id));
      if (ok) this.keep(owner, { ...kept, readyAt: now });
      // Signed in before, and not to this account any more.
      else if (kept.readyAt !== undefined) this.keep(owner, { since: kept.since });
      if (JSON.stringify(was) !== JSON.stringify(this.view(owner))) this.ports.changed();
    })().finally(() => this.looking.delete(owner));
    this.looking.set(owner, work);
    return work;
  }

  /** Stopped and started again, its helper's files written anew. */
  async restart(owner: HomeOwner): Promise<void> {
    await this.stop(owner);
    await this.start(owner);
    if (!(await this.connected(owner))) throw new Error('The Claude extension in it doesn’t answer');
  }

  /** Asked to close, so that it keeps its sign-ins; then its screen ends, and all that is left on it. */
  async stop(owner: HomeOwner): Promise<void> {
    const on = this.on.get(owner);
    if (!on) return this.closing.get(owner);
    this.on.delete(owner);
    on.over = true;
    const work = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, CLOSE_MS);
      on.chrome.onExit(() => (clearTimeout(timer), resolve()));
      on.chrome.kill();
    }).then(() => on.xvnc.kill());
    this.closing.set(owner, work.finally(() => this.closing.delete(owner)));
    this.ports.changed();
    return work;
  }

  /** Its profile goes, with every sign-in in it. */
  async remove(owner: HomeOwner): Promise<void> {
    await this.stop(owner);
    const home = this.homes.of(owner);
    for (const p of [home.chrome, this.file(home), this.homeDir(home), path.join(home.dir, 'chrome-helper')]) rmSync(p, { recursive: true, force: true });
    this.problems.delete(owner);
    this.ports.changed();
  }

  /** Beluga goes: their screens end now. */
  stopAll(): void {
    for (const on of this.on.values()) (on.over = true, on.chrome.kill(), on.xvnc.kill());
    this.on.clear();
  }

  /** Whose screen this port is; undefined: nobody's. */
  ownerOfPort(port: number): HomeOwner | undefined {
    return [...this.on].find(([, on]) => on.port === port)?.[0];
  }

  /** Those nobody used for a while stop. */
  tick(): void {
    const now = this.ports.now();
    for (const [owner, on] of this.on) if (now - Math.max(on.used, on.seen) > IDLE_MS) void this.stop(owner);
  }

  // ---- starting

  private start(owner: HomeOwner): Promise<On> {
    const had = this.on.get(owner);
    if (had) return Promise.resolve(had);
    const going = this.starting.get(owner);
    if (going) return going;
    const work = this.boot(owner)
      .then(
        (on) => {
          this.problems.delete(owner);
          return on;
        },
        (err: unknown) => {
          this.problems.set(owner, words(err));
          throw err;
        },
      )
      .finally(() => {
        this.starting.delete(owner);
        this.ports.changed();
      });
    this.starting.set(owner, work);
    return work;
  }

  private async boot(owner: HomeOwner): Promise<On> {
    const { ports } = this;
    const cant = this.cant();
    if (cant) throw new Error(cant);
    const missing = this.missing();
    if (missing.length) throw new Error(`An admin installs ${missing.join(', ')} here first`);
    const claude = ports.claude();
    if (!claude) throw new Error('Claude Code isn’t installed here');
    await this.closing.get(owner);
    await this.makeRoom();
    const home = this.homes.of(owner);
    if (!this.kept(owner)) this.keep(owner, { since: ports.now() });
    const its = this.homeDir(home);
    for (const dir of [home.chrome, path.join(home.chrome, 'NativeMessagingHosts'), its]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const f of helperFiles(home, claude)) writeFileSync(f.file, f.text, { mode: f.mode });
    // None of this owner's runs here now: what a crash left would keep it from starting.
    for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) rmSync(path.join(home.chrome, name), { force: true });
    const [password, viewOnly] = [vncPassword(ports.random(8)), vncPassword(ports.random(8))];
    const [port, passwordFile] = await Promise.all([ports.freePort(), ports.writePasswords(home.dir, password, viewOnly)]);
    const xvnc = ports.startXvnc(xvncArgs({ displayFd: 3, port, passwordFile, geometry: '1360x900' }));
    try {
      const display = await xvnc.display;
      await ports.waitForPort(port);
      const manager = MANAGERS.map(ports.find).find(Boolean)!;
      const browser = BROWSERS.map(ports.find).find(Boolean)!;
      ports.startOn(manager, [], display, its);
      const chrome = ports.startOn(browser, chromeArgs(home.chrome), display, its);
      const now = ports.now();
      const on: On = { xvnc, chrome, port, password, used: now, seen: 0, lookedAt: 0, over: false };
      this.on.set(owner, on);
      const ended = (): void => {
        // Its owner closed the window, or it crashed: the screen is of no use without it.
        if (this.on.get(owner) === on && !on.over) void this.stop(owner);
      };
      chrome.onExit(ended);
      xvnc.onExit(ended);
      return on;
    } catch (err) {
      xvnc.kill();
      throw err;
    }
  }

  /** One more fits: else the one unused for longest goes, never one somebody uses. */
  private async makeRoom(): Promise<void> {
    // This one is among those that start.
    if (this.on.size + this.starting.size <= mostAtOnce(this.ports.totalMemory())) return;
    const now = this.ports.now();
    const last = (on: On): number => Math.max(on.used, on.seen);
    const [oldest] = [...this.on].sort(([, a], [, b]) => last(a) - last(b));
    if (!oldest || now - last(oldest[1]) < BUSY_MS) throw new Error('As many Chromes as its memory holds are in use here now. Try again in a few minutes');
    await this.stop(oldest[0]);
  }

  private async connected(owner: HomeOwner): Promise<boolean> {
    const until = this.ports.now() + CONNECT_MS;
    while (this.on.has(owner)) {
      if ((await this.ports.ids(owner)).length) return true;
      if (this.ports.now() >= until) return false;
      await new Promise((r) => setTimeout(r, LOOK_MS));
    }
    return false;
  }

  // ---- kept

  private file = (home: MemberHome): string => path.join(home.dir, 'chrome.json');
  private homeDir = (home: MemberHome): string => path.join(home.dir, 'chrome-home');

  private kept(owner: HomeOwner): z.infer<typeof Kept> | undefined {
    try {
      return Kept.parse(JSON.parse(readFileSync(this.file(this.homes.of(owner)), 'utf8')));
    } catch {
      return undefined;
    }
  }

  private keep(owner: HomeOwner, kept: z.infer<typeof Kept>): void {
    const file = this.file(this.homes.of(owner));
    writeFileSync(`${file}.tmp`, JSON.stringify(kept), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }
}

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0]!.slice(0, 300);
