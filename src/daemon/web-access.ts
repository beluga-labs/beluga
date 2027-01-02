import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { belugaEnv } from '../core/beluga-env.js';
import { belugaHome } from '../core/home.js';
import { activeRoute, inUse, type DoorOptions, closedFor, doorRoutes, locked, sessionCookie, viaHttps } from './web-join.js';
import { WebPassword, suggestPassword } from './web-password.js';
import { type JoinLink, JoinLimiter, LOCK_IDLE_MS, type WebSessionInfo, WebSessions } from './web-sessions.js';
import { readWindow, webHomeId } from './web-page.js';
import { PHONE_SESSION } from './web-names.js';
import { WebPush } from './web-push.js';
import { UNTIL, filesRoute } from './web-shell.js';
import { warmRoute } from './web-warm.js';
import { WebFiles, sweepUploads } from './web-files.js';
import type { Plugins } from '../plugins/plugins.js';
import { PluginFrames } from './web-plugins.js';
import { PUBLIC_JOIN_LIMITS, PublicReach, type PublicReachOptions, type PublicState } from './reach/public.js';
import { TailscaleReach, type TailscaleReachOptions, type TailscaleState, funnelVisitor, throughFunnel } from './reach/tailscale.js';
import { type WebArgs, WEB_HOST, WEB_PORT, type WebRoute, type WebSocketDoor, WebServer, checkBind, parseListen, webUrl } from './web.js';

/**
 * The daemon's web access: the web port (opened by `beluga web` or Settings, and again at every
 * start once it was), the browsers let in, and their join links. The API reaches it through
 * webAccessOf(session).
 */

export const webConfigPath = (): string => path.join(belugaHome(), 'web.json');
const WebConfig = z.object({ host: z.string().max(100), port: z.number().int().min(0).max(65535), allowedHosts: z.array(z.string().max(253)).max(20), public: z.boolean().optional(), tailscale: z.boolean().optional(), funnel: z.boolean().optional() });

export function readWebConfig(file = webConfigPath()): WebArgs | undefined {
  try {
    const parsed = WebConfig.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function writeWebConfig(config: WebArgs | undefined, file = webConfigPath()): void {
  if (!config) return void rmSync(file, { force: true });
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

/** The web port's number unless asked otherwise: BELUGA_WEB_PORT (the Mac app's end-to-end tests run many, on 0), else 7777. */
function defaultPort(): number {
  const raw = belugaEnv('WEB_PORT');
  const n = Number(raw);
  return raw && /^\d+$/.test(raw) && n <= 65535 ? n : WEB_PORT;
}

/** Don't open the web port (or its public link) at the next start: `beluga web --off` with no Beluga running. */
export const forgetWebConfig = (): void => writeWebConfig(undefined);

export interface WebStatus {
  readonly on: boolean;
  readonly url?: string;
  readonly sessions: readonly WebSessionInfo[];
  /** Whether browsers need a password besides their link, and since when. */
  readonly password: { readonly set: boolean; readonly setAt?: number };
  /** The public link (`beluga web --public`), while it's on. */
  readonly public?: PublicState;
  /** On the tailnet (`beluga web --tailscale`), while Serve is on. */
  readonly tailscale?: TailscaleState;
  /** Public at the ts.net address (`beluga web --funnel`), while Funnel is on. */
  readonly funnel?: { readonly url: string };
}

/** The tailnet address, its trusted login, and a join link under it for anyone else. */
export interface TailscaleLink extends TailscaleState {
  readonly link: JoinLink;
}

/** A public link and a join link under it. */
export interface PublicLink {
  readonly url: string;
  readonly link: JoinLink;
}

/** Said wherever the public link is asked for with no password set. */
export const PUBLIC_NEEDS_PASSWORD = 'A public address needs a password first: set one in Settings › Advanced › Web access, or with `beluga web password`.';
/** Browsers whose time is up are looked for this often. */
const LOOK_EVERY_MS = 60_000;

const isLoopbackHost = (host: string | undefined): boolean => !host || host === 'localhost' || /^127\./.test(host) || host === '::1';

export interface WebAccessOptions {
  readonly door: WebSocketDoor;
  readonly root?: string;
  readonly log?: (line: string) => void;
  /** This Beluga's version, for the page's first hello. */
  readonly version?: string;
  readonly sessions?: WebSessions;
  readonly password?: WebPassword;
  /** A new browser signed in, or wrong passwords used up a link or made a browser wait: told on this computer. */
  readonly onSignIn?: DoorOptions['onSignIn'];
  readonly onWrong?: DoorOptions['onWrong'];
  /** The password was set, changed or taken away, from the app or the command line: told too, as it opens the door. */
  readonly onPassword?: (what: 'set' | 'cleared') => void;
  /** Remember the port across restarts (off in tests). Default true. */
  readonly remember?: boolean;
  /** How the public link opens its tunnel (tests use a fake). */
  readonly publicReach?: PublicReachOptions;
  /** How Tailscale is asked (tests use a fake binary). */
  readonly tailscaleReach?: TailscaleReachOptions;
  /** A factory locked to its company's Tailscale (BLG-1582): why browsers off the tailnet are refused now, or undefined. */
  readonly offTailnetRefused?: () => string | undefined;
  /** Companion in a browser (web-companion.ts): who takes its link, and what serves its files. */
  /** Your plugins, whose pages are served here too (web-plugins.ts). */
  readonly plugins?: () => Plugins | undefined;
  readonly companion?: { readonly adopt: (ws: WebSocket, who: { session: string; name: string; os?: string }) => void; readonly media: WebRoute };
}

export class WebAccess {
  readonly sessions: WebSessions;
  /** What a browser must know besides having a link (docs/security.md, Web access). */
  readonly password: WebPassword;
  private watch?: NodeJS.Timeout;
  /** Uploads from browsers, and one-time download links to them. */
  readonly files = new WebFiles();
  /** Notifications in browsers with the page closed (web-push.ts). */
  readonly push: WebPush;
  private readonly limiter = new JoinLimiter();
  private server?: WebServer;
  private args?: WebArgs;
  private url?: string;
  private opening?: Promise<string>;
  /** The public link: a Cloudflare tunnel to the web port, while asked for. */
  readonly public: PublicReach;
  private publicWanted = false;
  /** Tailscale Serve in front of the web port, while asked for. */
  readonly tailscale: TailscaleReach;
  private tailscaleWanted = false;
  /** Tailscale Funnel instead: the same address, for everyone (one or the other). */
  private funnelWanted = false;
  private readonly funnelLimiter = new JoinLimiter(PUBLIC_JOIN_LIMITS.perAddress, PUBLIC_JOIN_LIMITS.total, PUBLIC_JOIN_LIMITS.windowMs);

  constructor(private readonly opts: WebAccessOptions) {
    this.password = opts.password ?? new WebPassword();
    this.sessions = opts.sessions ?? new WebSessions({ onRevoke: (id) => this.cutOff(id), needsPassword: () => this.password.isSet });
    this.public = new PublicReach({ ...(opts.log ? { log: opts.log } : {}), ...opts.publicReach });
    this.tailscale = new TailscaleReach({ ...(opts.log ? { log: opts.log } : {}), ...opts.tailscaleReach });
    this.push = new WebPush({ standing: (session) => this.standing(session), ...(opts.log ? { log: opts.log } : {}) });
    if (opts.remember !== false) sweepUploads();
  }

  get on(): boolean {
    return !!this.server;
  }

  /** Open the web port (or keep the one that's open, unless it's asked elsewhere); its link. */
  async start(want: Partial<WebArgs> = {}): Promise<string> {
    await this.opening?.catch(() => undefined);
    const args: WebArgs = { host: want.host ?? this.args?.host ?? WEB_HOST, port: want.port ?? this.args?.port ?? defaultPort(), allowedHosts: want.allowedHosts ?? this.args?.allowedHosts ?? [], ...(want.insecureHttp ? { insecureHttp: true } : {}) };
    if (this.server && this.url && this.args && sameArgs(this.args, args)) return this.url;
    this.opening = this.open(args);
    return this.opening;
  }

  private async open(args: WebArgs): Promise<string> {
    checkBind(args);
    const refused = this.opts.offTailnetRefused?.();
    if (refused && !isLoopbackHost(args.host)) throw new Error(refused);
    clearInterval(this.watch);
    await this.server?.close();
    this.server = undefined;
    const door: DoorOptions = {
      sessions: this.sessions,
      password: this.password,
      limitFor: (req) => (this.public.carries(req) ? { limiter: this.public.limiter, who: PublicReach.visitor(req) } : throughFunnel(this.tailscale, req) ? { limiter: this.funnelLimiter, who: funnelVisitor(req) } : { limiter: this.limiter, who: req.socket.remoteAddress ?? '?' }),
      trustedLogin: (req) => this.tailscale.trusted(req),
      isPublic: (req) => this.public.carries(req) || throughFunnel(this.tailscale, req),
      ...(this.opts.onSignIn ? { onSignIn: this.opts.onSignIn } : {}),
      ...(this.opts.onWrong ? { onWrong: this.opts.onWrong } : {}),
      ...(this.opts.log ? { log: this.opts.log } : {}),
    };
    const plugins = this.opts.plugins && new PluginFrames({
      plugins: this.opts.plugins,
      alive: (session, req) => !closedFor(door, req) && (session.startsWith(TAILSCALE_SESSION) ? !this.password.isSet && !!this.tailscale.state && !this.tailscale.state.funnel : this.sessions.isOpen(session)),
    });
    const sessionOf = (req: IncomingMessage): string | undefined => (closedFor(door, req) ? undefined : (this.sessions.check(sessionCookie(req, viaHttps(req)), inUse(req)) ?? (this.password.isSet ? undefined : tailscaleSession(this.tailscale.trusted(req)))));
    const untilOf = (req: IncomingMessage): number | undefined => {
      const session = sessionOf(req);
      return session?.startsWith(TAILSCALE_SESSION) ? Date.now() + LOCK_IDLE_MS : session ? this.sessions.openUntil(session) : undefined;
    };
    /** Somebody is at it (/active): until when what it kept may show moves on with it. */
    const saysUntil: WebRoute = (req, res, url) => {
      const until = url.pathname === '/active' ? untilOf(req) : undefined;
      if (until) res.setHeader(UNTIL, String(until));
      return false;
    };
    const server = new WebServer({
      door: this.opts.door,
      ...(plugins ? { plugins } : {}),
      host: args.host,
      port: args.port,
      allowedHosts: args.allowedHosts,
      extraHosts: () => [this.public.host, this.tailscale.host].filter((h): h is string => !!h),
      ...(this.opts.root ? { root: this.opts.root } : {}),
      // A browser let in (and not locked), or (BLG-655) your own Tailscale login as Serve vouches for it: with a password set, that only takes the link's place.
      authorize: sessionOf,
      until: untilOf,
      routes: doorRoutes(door),
      authedRoutes: [saysUntil, activeRoute, filesRoute(() => server.root), this.push.route(sessionOf, (session) => this.who(session)), ...(plugins ? [plugins.mods] : []), ...(this.opts.companion ? [this.opts.companion.media] : []), ...this.files.routes(this.opts.log)],
      ...(this.opts.companion ? { companion: { adopt: (ws, session) => this.opts.companion!.adopt(ws, this.who(session ?? '')) } } : {}),
      publicFiles: isPublicFile,
      locked: locked(door),
      page: () => ({ version: this.opts.version ?? 'web', home: webHomeId(), window: readWindow() }),
      ...(this.opts.log ? { log: this.opts.log } : {}),
    });
    const at = await server.listen();
    this.server = server;
    clearInterval(this.watch);
    this.watch = setInterval(() => this.sessions.lockDue(server.openSessions()), LOOK_EVERY_MS);
    this.watch.unref();
    this.args = { ...args, port: args.port === 0 ? at.port : args.port };
    this.url = webUrl(at.host, at.port);
    // An address that sends the session in the clear isn't opened again by itself at the next start.
    if (!args.insecureHttp) this.remember();
    this.opts.log?.(`web UI on ${this.url}${server.root ? '' : ' (not built)'}`);
    // A public link follows the port it points at.
    if (this.publicWanted && !this.opts.offTailnetRefused?.()) void this.public.start(this.args.port).catch((err: unknown) => this.opts.log?.(`web: public link: ${err instanceof Error ? err.message : String(err)}`));
    if (this.funnelWanted && !this.opts.offTailnetRefused?.()) void this.tailscale.startFunnel(this.args.port).catch((err: unknown) => this.opts.log?.(`web: funnel: ${err instanceof Error ? err.message : String(err)}`));
    if (this.tailscaleWanted) void this.tailscale.start(this.args.port).catch((err: unknown) => this.opts.log?.(`web: tailscale: ${err instanceof Error ? err.message : String(err)}`));
    return this.url;
  }

  private remember(): void {
    if (this.opts.remember === false || !this.args) return;
    writeWebConfig({ host: this.args.host, port: this.args.port, allowedHosts: this.args.allowedHosts, ...(this.publicWanted ? { public: true } : {}), ...(this.tailscaleWanted ? { tailscale: true } : {}), ...(this.funnelWanted ? { funnel: true } : {}) });
  }

  /** The web port's address must be reachable at 127.0.0.1, where a tunnel or Serve sends what comes in. */
  private loopbackPort(what: string): number {
    const args = this.args!;
    if (!args.host.startsWith('127.') && !['localhost', '0.0.0.0', '::'].includes(args.host)) throw new Error(`${what} reaches the web port at 127.0.0.1, and it listens on ${args.host}. \`beluga web --listen 127.0.0.1\` first.`);
    return args.port;
  }

  /**
   * On the tailnet (`beluga web --tailscale`): Tailscale Serve in front of the web port (opened
   * first when it's closed), at https://<box>.<tailnet>.ts.net. Reopened at every start until off.
   */
  async goTailscale(): Promise<TailscaleLink> {
    await this.start();
    const port = this.loopbackPort('Tailscale Serve');
    const state = await this.tailscale.start(port);
    this.tailscaleWanted = true;
    // Serve at the same address takes Funnel's place.
    this.funnelWanted = false;
    this.remember();
    return { ...state, link: this.sessions.link(state.url) };
  }

  /** Stop serving on the tailnet, or to everyone (the web port stays as it is). */
  async stopTailscale(): Promise<void> {
    this.tailscaleWanted = false;
    this.funnelWanted = false;
    await this.tailscale.stop();
    this.dropLogins();
    this.push.sweep((session) => session.startsWith(TAILSCALE_SESSION));
    if (this.server) this.remember();
  }

  /** Let in by their login alone, they have no session to sign out of: they end with Serve. */
  private dropLogins(): void {
    for (const id of this.server?.openSessions() ?? []) if (id.startsWith(TAILSCALE_SESSION)) this.server?.drop(id, 'Tailscale was turned off');
  }

  /**
   * Public at an address that stays (`beluga web --funnel`, BLG-2006): Tailscale Funnel in front of the web port. As
   * public as the Cloudflare link, so behind the same gate: the password, the strict limits, no login believed.
   */
  async goFunnel(opts: { remembered?: boolean } = {}): Promise<PublicLink> {
    const refused = this.opts.offTailnetRefused?.();
    if (refused) throw new Error(refused);
    if (!this.password.isSet && !opts.remembered) throw new Error(PUBLIC_NEEDS_PASSWORD);
    await this.start();
    const port = this.loopbackPort('Tailscale Funnel');
    const { url } = await this.tailscale.startFunnel(port).catch(async (err: unknown) => {
      // It was on the tailnet before: it stays there.
      if (this.tailscaleWanted) await this.tailscale.start(port).catch(() => undefined);
      throw err;
    });
    this.funnelWanted = true;
    this.tailscaleWanted = false;
    this.dropLogins();
    this.remember();
    return { url, link: this.sessions.link(url) };
  }

  /**
   * The public link (`beluga web --public`): the web port behind a Cloudflare quick tunnel, opened
   * first when it's closed. Its https address, and a join link under it. Reopened at every start
   * until turned off.
   */
  async goPublic(opts: { remembered?: boolean } = {}): Promise<PublicLink> {
    const refused = this.opts.offTailnetRefused?.();
    if (refused) throw new Error(refused);
    // One that was on before there were passwords opens again, and only says to set one (web-join.ts publicGate).
    if (!this.password.isSet && !opts.remembered) throw new Error(PUBLIC_NEEDS_PASSWORD);
    await this.start();
    const port = this.loopbackPort('The public link');
    this.publicWanted = true;
    try {
      const url = await this.public.start(port);
      this.remember();
      return { url, link: this.sessions.link(url) };
    } catch (err) {
      this.publicWanted = false;
      throw err;
    }
  }

  /** Close the public link (the web port stays as it is). */
  stopPublic(): void {
    this.publicWanted = false;
    this.public.stop();
    if (this.server) this.remember();
  }

  /** A one-time join link (opening the port first when it's closed). `listen` as `beluga web --listen`. */
  async link(listen?: string, allowHosts?: readonly string[], insecureHttp?: boolean, via: 'local' | 'tailscale' | 'public' | 'funnel' = 'local'): Promise<JoinLink> {
    const url = await this.start({ ...(listen ? parseListen(listen) : {}), ...(allowHosts?.length ? { allowedHosts: allowHosts.map((h) => h.toLowerCase()) } : {}), ...(insecureHttp ? { insecureHttp } : {}) });
    if (via === 'local') return this.sessions.link(url);
    if ((via === 'public' || via === 'funnel') && !this.password.isSet) throw new Error(PUBLIC_NEEDS_PASSWORD);
    const base = via === 'public' ? this.public.state?.url : this.tailscale.state?.url;
    if (!base) throw new Error(via === 'tailscale' ? 'Beluga isn’t on your tailnet now.' : 'The public address isn’t up now.');
    return this.sessions.link(base);
  }

  /** The ways in this computer offers besides its own: Tailscale, when it's installed and logged in. */
  async ways(): Promise<{ tailscale?: { name: string } }> {
    const self = await this.tailscale.self().catch((err: unknown) => void this.opts.log?.(`web: no Tailscale to offer: ${err instanceof Error ? err.message : String(err)}`));
    return self ? { tailscale: { name: self.name } } : {};
  }

  /** Set or change the password: every browser has to give the new one, and what's open is cut off now. */
  async setPassword(password: string): Promise<void> {
    await this.password.set(password);
    this.sessions.lockAll();
    for (const id of this.server?.openSessions() ?? []) this.server?.drop(id, 'The password changed');
    this.opts.log?.('web: a new password for browsers; every browser is locked');
    this.opts.onPassword?.('set');
  }

  /** No password: every browser is signed out (a locked one must not open by itself), and a link alone lets one in again. */
  clearPassword(): void {
    if (this.publicWanted || this.public.state || this.funnelWanted || this.tailscale.state?.funnel) throw new Error('A public address needs its password. Turn it off first.');
    this.password.clear();
    this.sessions.forgetAll();
    this.opts.log?.('web: no password for browsers any more; every browser is signed out');
    this.opts.onPassword?.('cleared');
  }

  /** How a browser stands, for its notifications. Your Tailscale login has no session: it's out only once Tailscale is turned off here. */
  private standing(session: string): 'open' | 'locked' | 'gone' | 'off' {
    // Browser access is off: nobody is let in, and nothing goes out to them either.
    if (!this.server) return 'off';
    if (session.startsWith(TAILSCALE_SESSION)) return !this.password.isSet && this.tailscale.state && !this.tailscale.state.funnel ? 'open' : 'locked';
    const known = this.sessions.list().find((s) => s.id === session);
    return !known ? 'gone' : known.locked ? 'locked' : 'open';
  }

  /** Whose session it is, in words for the computer's own screens. */
  private who(session: string): { session: string; name: string; os?: string } {
    const known = this.sessions.list().find((s) => s.id === session);
    return { session, name: known?.name ?? 'A browser on your tailnet', ...(known ? { os: known.os } : {}) };
  }

  /** Close this browser's sockets now (it was revoked, or locked): its page comes back at the door. */
  cutOff(id: string): void {
    this.push?.sweep();
    this.server?.drop(id);
  }

  suggestPassword(): string {
    return suggestPassword();
  }

  status(): WebStatus {
    const pub = this.public.state;
    const tailnet = this.tailscale.state;
    return { on: this.on, ...(this.url && this.server ? { url: this.url } : {}), sessions: this.sessions.list(), password: { set: this.password.isSet, ...(this.password.setAt ? { setAt: this.password.setAt } : {}) }, ...(pub ? { public: pub } : {}), ...(tailnet?.funnel ? { funnel: { url: tailnet.url } } : tailnet ? { tailscale: tailnet } : {}) };
  }

  revoke(idOrName: string): WebSessionInfo {
    return this.sessions.revoke(idOrName);
  }

  /** What serves Full Beluga on a phone (BLG-2000): the same page and socket as the web port's, on no port at all, for connections a linked phone brings. */
  private forPhones?: WebServer;
  servePhone(stream: Duplex, device: string, frames = false, opened?: () => void): void {
    const server = (this.forPhones ??= this.makeForPhones());
    const who = `${PHONE_SESSION}${device}`;
    if (opened) this.phoneOpened.set(who, opened);
    server.take(stream, who, frames);
  }

  /** What to say when a phone's page is up, not only its files fetched. */
  private readonly phoneOpened = new Map<string, () => void>();

  private makeForPhones(): WebServer {
    // A plugin's frame has no cookie to show the phone's proxy either: that lets it in by a secret of its own (companion/full-proxy.ts).
    const plugins: PluginFrames | undefined = this.opts.plugins && new PluginFrames({ plugins: this.opts.plugins, whoOf: (req) => server.whoOf(req) ?? server.framesOf(req), alive: () => true });
    const server: WebServer = new WebServer({
      ...(plugins ? { plugins } : {}),
      door: {
        adopt: (ws, session) => {
          this.opts.door.adopt(ws, session);
          if (session) this.phoneOpened.get(session)?.();
        },
      },
      ...(this.opts.root ? { root: this.opts.root } : {}),
      // Who it is was settled by its link; a request can say nothing that changes it.
      authorize: (req) => server.whoOf(req),
      authedRoutes: [activeRoute, ...(plugins ? [plugins.mods] : []), warmRoute(() => server.pageFiles()), ...this.files.routes(this.opts.log)],
      page: () => ({ version: this.opts.version ?? 'web', home: webHomeId(), window: readWindow(), phone: true }),
      ...(this.opts.log ? { log: this.opts.log } : {}),
    });
    return server;
  }

  /** Close the web port and don't open it at the next start (browsers stay let in for when it's back). */
  async stop(): Promise<void> {
    await this.opening?.catch(() => undefined);
    this.publicWanted = false;
    this.public.stop();
    if (this.tailscaleWanted || this.funnelWanted || this.tailscale.state) await this.stopTailscale();
    clearInterval(this.watch);
    await this.server?.close();
    this.server = undefined;
    this.url = undefined;
    if (this.opts.remember !== false) writeWebConfig(undefined);
  }

  /** Close the port for the daemon's stop (it opens again at the next start). */
  async close(): Promise<void> {
    await this.opening?.catch(() => undefined);
    this.public.stop();
    clearInterval(this.watch);
    await this.server?.close();
    await this.forPhones?.close();
    this.server = undefined;
    this.forPhones = undefined;
  }
}

/** What Add to Home Screen / Dock fetches without a session: the manifest and the icons, nothing else. */
export const isPublicFile = (pathname: string): boolean => pathname === '/manifest.webmanifest' || pathname === '/favicon.ico' || /^\/icons\/[a-z0-9-]+\.png$/.test(pathname);

/** The socket's name for a browser your Tailscale login vouches for (not a stored session: nothing to revoke but Serve). */
const TAILSCALE_SESSION = 'tailscale:';
const tailscaleSession = (login: string | undefined): string | undefined => (login ? `${TAILSCALE_SESSION}${login}` : undefined);

const sameArgs = (a: WebArgs, b: WebArgs): boolean => a.host === b.host && (a.port === b.port || b.port === 0) && a.allowedHosts.join() === b.allowedHosts.join();

/** Which web access serves a session (the daemon's), so the API can reach it. */
const access = new WeakMap<object, WebAccess>();
export const attachWebAccess = (session: object, web: WebAccess): void => void access.set(session, web);
/** Its notifications in browsers; none where no web access is (tests, a tool). */
export const webPushOf = (session: object): WebPush | undefined => access.get(session)?.push;
export function webAccessOf(session: object): WebAccess {
  const web = access.get(session);
  if (!web) throw new Error('Web access needs Beluga’s daemon.');
  return web;
}
