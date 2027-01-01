import { randomBytes, randomUUID } from 'node:crypto';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpSignIn } from '../shared/mcp.js';
import { carefulFetch, type FetchRules } from './adapters/careful-fetch.js';
import { listenForCallback } from './adapters/sign-in-callback.js';
import type { Account, SignInFile } from './adapters/sign-in-file.js';
import { hasOwnKey, type McpServer, notSafe, type Reach, secretsOf, webAddress } from './domain/server.js';
import { withoutSecrets } from './domain/words.js';
import { FOR_SECRETS, SignInFlow, issuerOf, renewTokens, revokeTokens, tokenValues, whatItAsks } from './oauth.js';
import { ServerError } from './ports/server-link.js';

/**
 * Beluga's own sign-ins to web MCP servers: the page for your browser, the tokens it brings back,
 * their refresh, and more than one account on a server. Only names leave this file: a token goes to
 * its server and to the file that keeps it, nowhere else.
 */

/** An account as a screen may see it. */
export interface AccountView {
  readonly id: string;
  readonly name: string;
  /** Its server refused it: sign in again. */
  readonly expired: boolean;
  /** You signed in on this computer, not on another one of yours. */
  readonly here: boolean;
}

/** Your other computers, which use the same sign-ins (device-sync.ts). */
export interface SharedWith {
  /** This computer's id among yours. */
  readonly self: () => string | undefined;
  /** Before a refresh token is spent: hears what the others have by now, and has them wait. How to say that it is done. */
  readonly turn: (account: string) => Promise<() => void>;
  /** An account came, changed or went here: the others hear it. */
  readonly tell: () => void;
}

type WebReach = Extract<Reach, { kind: 'http' | 'sse' }>;

/** A sign-in from the moment it's asked for until it's over: stopped, nothing more is asked and nothing is kept. */
interface Waiting {
  readonly stop: (why: Error) => void;
  readonly done: Promise<boolean>;
  /** The account it's for, when that one signs in again. */
  readonly account?: string;
  /** The port its page comes back to, when the settings name one. */
  readonly port?: number;
}

export interface SignInTimes {
  /** How long a sign-in waits for you in the browser. */
  readonly waitMs: number;
  /** One request to a server. */
  readonly requestMs: number;
}
const TIMES: SignInTimes = { waitMs: 5 * 60_000, requestMs: 20_000 };
/** A token this close to its end is refreshed first. */
const SOON_MS = 60_000;
const NAME_MAX = 60;
/** Values remembered for each account: a token and its refresh token for a day of hourly refreshes. */
const HAD_MAX = 50;
const ERROR_MAX = 300;

export class SignIns {
  private readonly waiting = new Map<string, Waiting>();
  private readonly refreshing = new Map<string, Promise<Account | undefined>>();
  /** Every token an account had since Beluga started: a server can repeat the one before. In memory only. */
  private readonly had = new Map<string, readonly string[]>();
  private readonly errors = new Map<string, string>();
  private readonly listeners = new Set<(url: string) => void>();
  private readonly times: SignInTimes;

  constructor(
    private readonly file: SignInFile,
    private readonly opts: { readonly times?: Partial<SignInTimes>; readonly now?: () => number; readonly shared?: SharedWith } = {},
  ) {
    this.times = { ...TIMES, ...opts.times };
  }

  accounts(url: string): readonly AccountView[] {
    const at = webAddress(url);
    return this.file.accounts().filter((a) => a.url === at).map((a) => ({ id: a.id, name: a.name, expired: !a.tokens, here: this.isFromHere(a) }));
  }

  /** The one your agents use there: signed in to on this computer, else the newest of your other computers. */
  account(url: string): AccountView | undefined {
    const at = webAddress(url);
    const all = this.file.accounts().filter((a) => a.url === at).sort((a, b) => Number(this.isFromHere(b)) - Number(this.isFromHere(a)) || b.added - a.added || (a.id < b.id ? -1 : 1));
    return this.accounts(url).find((a) => a.id === all[0]?.id);
  }

  /** Start signing in: the page for your browser. `account`: sign in to that one again; else it's a new one. */
  async start(server: McpServer, account?: string): Promise<McpSignIn> {
    const { reach } = server;
    if (reach.kind !== 'http' && reach.kind !== 'sse') return { error: `${server.label} isn’t a web server, so there is no sign-in.` };
    if (hasOwnKey(reach)) return { error: `${server.label} has a key of its own in your agent’s settings (the Authorization header), so a sign-in wouldn’t be used. Change the key there, or take it out to sign in.` };
    if (notSafe(reach.url)) return { error: `${server.label} isn’t on https, so a sign-in there could be read by others.` };
    const key = webAddress(reach.url);
    const port = reach.oauth?.callbackPort;
    // Its port is free again at once.
    for (const [at, w] of [...this.waiting]) if (at === key || (port !== undefined && w.port === port)) w.stop(new Canceled());
    this.errors.delete(key);
    const over = new AbortController();
    let settle!: (signedIn: boolean) => void;
    const entry: Waiting = { stop: (why) => over.abort(why), done: new Promise((resolve) => (settle = resolve)), ...(account ? { account } : {}), ...(port !== undefined ? { port } : {}) };
    this.waiting.set(key, entry);
    over.signal.addEventListener('abort', () => this.waiting.get(key) === entry && this.waiting.delete(key), { once: true });
    try {
      const { page, finish } = await this.begin(server, reach, account, over);
      void finish().then(settle);
      return { url: page.href };
    } catch (err) {
      const why: unknown = over.signal.aborted ? over.signal.reason : err;
      over.abort(why);
      settle(false);
      return { error: why instanceof Canceled ? 'The sign-in was stopped.' : this.say(why, server) };
    }
  }

  /** Why there is no sign-in to make at this server now; undefined: it asks for one. */
  async noSignIn(server: McpServer): Promise<string | undefined> {
    const { reach } = server;
    if (reach.kind !== 'http' && reach.kind !== 'sse') return `${server.label} isn’t a web server, so there is no sign-in.`;
    try {
      return (await this.asks(reach)) ? undefined : worksWithout(server);
    } catch (err) {
      return this.say(err, server);
    }
  }

  /** Waits for the sign-in started with start: true once signed in, false when it failed or gave up; undefined when none is waiting. */
  done(url: string): Promise<boolean | undefined> {
    return this.waiting.get(webAddress(url))?.done ?? Promise.resolve(undefined);
  }

  /** A sign-in starts, or waits for the browser, now. */
  isWaiting(url: string): boolean {
    return this.waiting.has(webAddress(url));
  }

  /** Why the last sign-in there didn't finish. */
  lastError(url: string): string | undefined {
    return this.errors.get(webAddress(url));
  }

  cancel(url: string): void {
    this.waiting.get(webAddress(url))?.stop(new Canceled());
  }

  /** Forget an account and its tokens. The others stay. */
  remove(id: string): boolean {
    const account = this.file.accounts().find((a) => a.id === id);
    if (!account) return false;
    for (const w of [...this.waiting.values()]) if (w.account === id) w.stop(new Canceled());
    this.file.edit((all) => all.filter((a) => a.id !== id));
    this.end([account]);
    return true;
  }

  /** Sign out of this account's server: with every account there, or one of your other computers' would take its place. */
  signOut(id: string): boolean {
    const url = this.file.accounts().find((a) => a.id === id)?.url;
    const all = this.file.accounts().filter((a) => a.url === url);
    for (const a of all) this.remove(a.id);
    return all.length > 0;
  }

  /** Your computers no longer share their sign-ins: each keeps those made on it. A refresh token in two places that don't talk would end both. */
  keepOwnOnly(): void {
    const others = this.file.accounts().filter((a) => !this.isFromHere(a));
    if (!others.length) return;
    this.file.edit((all) => all.filter((a) => !others.some((o) => o.id === a.id)), [], true);
    for (const url of new Set(others.map((a) => a.url))) this.changed(url);
  }

  /** What another computer of yours brought is in the file: these addresses have an account that came, went or is good again. */
  arrived(urls: ReadonlySet<string>): void {
    for (const url of urls) this.changed(url);
  }

  private isFromHere(a: Account): boolean {
    return a.from === undefined || a.from === this.opts.shared?.self();
  }

  /** Signed out: here at once, on your other computers, and at the server when it takes that. */
  private end(accounts: readonly Account[]): void {
    for (const url of new Set(accounts.map((a) => a.url))) this.changed(url);
    this.opts.shared?.tell();
    for (const { client, tokens, issuer } of accounts) if (tokens) void revokeTokens({ client, token: tokens.refresh_token ?? tokens.access_token, issuer }, this.fetchWithin(FOR_SECRETS)).catch(() => undefined);
  }

  /** Told the address whose accounts came, went or were refused. Returns how to stop. */
  onChange(listener: (url: string) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Stop every sign-in that starts or waits. */
  close(): void {
    for (const w of [...this.waiting.values()]) w.stop(new Canceled());
  }

  /** Requests to this server as its account: the token goes to the server's own address only, and is refreshed when it ends. */
  fetchFor(server: McpServer): FetchLike | undefined {
    const { account, reach } = server;
    if (!account || (reach.kind !== 'http' && reach.kind !== 'sse')) return undefined;
    const { origin } = new URL(reach.url);
    const send = carefulFetch({ own: Object.keys(reach.headers) });
    return async (url, init) => {
      if (new URL(url).origin !== origin) return send(url, init);
      const now = await this.fresh(account.id);
      const res = await send(url, asAccount(init, now));
      if (res.status !== 401) return res;
      // Ended before its time, or the server forgot it: one new token, one more try.
      const next = await this.refresh(account.id, now.tokens?.access_token);
      if (!next) return res;
      await res.body?.cancel().catch(() => undefined);
      return send(url, asAccount(init, next));
    };
  }

  /** The values of a server's sign-in that no message may repeat. */
  secretsFor(server: McpServer): string[] {
    if (!server.account) return [];
    const account = this.file.accounts().find((a) => a.id === server.account!.id);
    if (account) this.remember(account);
    return [...(this.had.get(server.account.id) ?? [])];
  }

  private remember(account: Account): void {
    const had = this.had.get(account.id) ?? [];
    const more = secretsIn(account).filter((s) => !had.includes(s));
    if (more.length) this.had.set(account.id, [...had, ...more].slice(-HAD_MAX));
  }

  /** The page to open, and what waits for it to come back. `over` ends either at once. */
  private async begin(server: McpServer, reach: WebReach, again: string | undefined, over: AbortController): Promise<{ readonly page: URL; readonly finish: () => Promise<boolean> }> {
    const key = webAddress(reach.url);
    const own = reach.oauth ?? {};
    const state = randomBytes(32).toString('base64url');
    // A client id of the owner's own is registered with a fixed address, and agents use `localhost` in it.
    const callback = await listenForCallback({ state, host: own.clientId ? 'localhost' : '127.0.0.1', ...(own.callbackPort ? { port: own.callbackPort } : {}) });
    if (over.signal.aborted) callback.close();
    over.signal.throwIfAborted();
    over.signal.addEventListener('abort', callback.close, { once: true });
    const asked = await this.asks(reach, over.signal);
    if (!asked) throw new Error(worksWithout(server));
    const scope = own.scopes?.join(' ') ?? asked.scope;
    const flow = new SignInFlow(callback.redirectUrl, state, { ...(own.clientId ? { clientId: own.clientId } : {}), ...(scope ? { scope } : {}) });
    const fetchFn = this.fetchWithin(FOR_SECRETS, over.signal);
    const page = await flow.open(reach, asked, fetchFn);
    over.signal.throwIfAborted();

    const stopped = new Promise<never>((_, reject) => over.signal.addEventListener('abort', () => reject(over.signal.reason), { once: true }));
    stopped.catch(() => undefined);
    const timer = setTimeout(() => over.abort(new Error('Nobody finished the sign-in in the browser, so Beluga stopped waiting.')), this.times.waitMs);
    timer.unref();
    const finish = async (): Promise<boolean> => {
      try {
        const { code, iss } = await Promise.race([callback.answer, stopped]);
        flow.checkSender(iss);
        await Promise.race([flow.finish(reach, asked, code, fetchFn), stopped]);
        // Stopped as the tokens came: they're not kept.
        over.signal.throwIfAborted();
        this.keep(key, flow, again);
        this.changed(key);
        this.opts.shared?.tell();
        return true;
      } catch (err) {
        if (!(err instanceof Canceled)) this.errors.set(key, this.say(err, server, flow.secrets()));
        return false;
      } finally {
        clearTimeout(timer);
        over.abort(new Canceled());
      }
    };
    return { page, finish };
  }

  private asks(reach: WebReach, signal?: AbortSignal): ReturnType<typeof whatItAsks> {
    return whatItAsks(reach, this.fetchWithin({ own: Object.keys(reach.headers) }, signal));
  }

  private keep(url: string, flow: SignInFlow, again: string | undefined): void {
    const { client, given, discovery } = flow;
    if (!client || !given || !discovery) throw new Error('The server gave no token.');
    // Who signed in is all that the OpenID token is for.
    const { id_token: who, ...tokens } = given;
    const email = emailIn(who);
    this.file.edit((all) => {
      const old = all.find((a) => a.id === again && a.url === url);
      const account: Account = {
        id: old?.id ?? randomUUID(),
        url,
        // Signed in again, it may be someone else.
        name: old && (!email || email === old.name) ? old.name : freeName(email ?? 'Account', all.filter((a) => a.url === url && a !== old).map((a) => a.name)),
        client: client as Account['client'],
        tokens,
        ...this.ends(tokens),
        issuer: issuerOf(discovery),
        added: old?.added ?? this.now(),
        rev: (old?.rev ?? 0) + 1,
        ...this.madeHere(),
        ...(this.opts.shared?.self() ? { from: this.opts.shared.self()! } : {}),
      };
      this.remember(account);
      return old ? all.map((a) => (a === old ? account : a)) : [...all, account];
    });
  }

  /** The account with a token good for a request, refreshed first when it's about to end. */
  private async fresh(id: string): Promise<Account> {
    const account = this.file.accounts().find((a) => a.id === id);
    if (!account?.tokens) throw needsYou();
    if (account.expiresAt === undefined || account.expiresAt - this.now() > SOON_MS || !account.tokens.refresh_token) return account;
    const next = await this.refresh(id, account.tokens.access_token);
    if (!next) throw needsYou();
    return next;
  }

  /** One refresh at a time per account, also with another Beluga on this computer: servers end a sign-in whose old refresh token comes twice. */
  private refresh(id: string, spent: string | undefined): Promise<Account | undefined> {
    const going = this.refreshing.get(id);
    if (going) return going;
    const work = this.file.alone(id, this.times.requestMs * 2, () => this.renew(id, spent)).finally(() => this.refreshing.delete(id));
    this.refreshing.set(id, work);
    return work;
  }

  private async renew(id: string, spent: string | undefined): Promise<Account | undefined> {
    const done = await this.opts.shared?.turn(id);
    try {
      return await this.spend(id, spent);
    } finally {
      done?.();
    }
  }

  private async spend(id: string, spent: string | undefined): Promise<Account | undefined> {
    const account = this.file.accounts().find((a) => a.id === id);
    if (!account?.tokens) return undefined;
    // Another request, another Beluga or another computer of yours already renewed it.
    if (account.tokens.access_token !== spent) return account;
    this.remember(account);
    // Signed in again, or removed, while the server answered: that stays as it is.
    const change = (edit: (a: Account) => Account): Account | undefined => {
      this.file.edit((all) => (all.some((a) => a.id === id && a.tokens?.access_token === spent) ? all.map((a) => (a.id === id ? edit(a) : a)) : all));
      return this.file.accounts().find((a) => a.id === id && a.tokens);
    };
    const refused = (): Account | undefined => {
      const now = change(({ tokens: _gone, expiresAt: _end, ...rest }) => rest);
      if (!now) this.changed(account.url);
      return now;
    };
    if (!account.tokens.refresh_token) return refused();
    try {
      const tokens = await renewTokens({ client: account.client, refreshToken: account.tokens.refresh_token, issuer: account.issuer }, this.fetchWithin(FOR_SECRETS));
      if (tokens === 'refused') return refused();
      this.remember({ ...account, tokens });
      return change(({ expiresAt: _end, ...rest }) => ({ ...rest, tokens, ...this.ends(tokens), rev: rest.rev + 1, ...this.madeHere() }));
    } catch (err) {
      // The server is away: the sign-in may still be good.
      throw new ServerError('failed', `Its sign-in couldn’t be renewed: ${cut(withoutSecrets(reason(err), secretsIn(account)))}`);
    }
  }

  private madeHere(): { by?: string } {
    const self = this.opts.shared?.self();
    return self ? { by: self } : {};
  }

  private ends(tokens: OAuthTokens): { expiresAt?: number } {
    return tokens.expires_in ? { expiresAt: this.now() + tokens.expires_in * 1_000 } : {};
  }

  private fetchWithin(rules: FetchRules, signal?: AbortSignal): FetchLike {
    const send = carefulFetch(rules);
    return (url, init) => {
      const signals = [AbortSignal.timeout(this.times.requestMs), signal, init?.signal].filter((s): s is AbortSignal => Boolean(s));
      return send(url, { ...init, signal: AbortSignal.any(signals) });
    };
  }

  private say(err: unknown, server: McpServer, secrets: readonly string[] = []): string {
    const words = reason(err);
    if (/dynamic client registration/i.test(words)) return `${server.label} doesn’t let apps register by themselves: it needs a client id. Create one with that service, add it to the server in your agent’s settings (in Claude Code: "oauth": { "clientId": "…", "callbackPort": … }), then try again.`;
    return cut(withoutSecrets(words, [...secretsOf(server.reach), ...secrets]));
  }

  private changed(url: string): void {
    for (const listener of [...this.listeners]) listener(url);
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }
}

/** The owner stopped it, or started another: nothing went wrong. */
class Canceled extends Error {}

function asAccount(init: RequestInit | undefined, account: Account): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set('authorization', `Bearer ${account.tokens?.access_token ?? ''}`);
  return { ...init, headers };
}

/** Who signed in, when the server says it (an OpenID token that came straight from it). Only a name to show. */
function emailIn(idToken: string | undefined): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(idToken?.split('.')[1] ?? '', 'base64url').toString('utf8')) as { email?: unknown };
    return typeof claims.email === 'string' && claims.email ? claims.email.slice(0, NAME_MAX) : undefined;
  } catch {
    return undefined;
  }
}

function freeName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name;
  for (let n = 2; ; n++) if (!taken.includes(`${name} ${n}`)) return `${name} ${n}`;
}

const secretsIn = (a: Account): string[] => [...(a.tokens ? tokenValues(a.tokens) : []), ...(a.client.client_secret ? [a.client.client_secret] : [])];
const worksWithout = (server: McpServer): string => `${server.label} works without a sign-in, so there is nothing to sign in to.`;
const needsYou = (): ServerError => new ServerError('needs-auth', 'It needs you to sign in.');
const cut = (text: string): string => (text.length > ERROR_MAX ? `${text.slice(0, ERROR_MAX - 1)}…` : text);

function reason(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === 'TimeoutError') return 'The server didn’t answer in time.';
  return err.cause instanceof Error && err.cause.message ? `${err.message}: ${err.cause.message}` : err.message || err.name;
}
