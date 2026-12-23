import { randomBytes, randomUUID } from 'node:crypto';
import { auth, extractWWWAuthenticateParams, type OAuthClientProvider, type OAuthDiscoveryState, refreshAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import { InvalidClientError, InvalidGrantError, UnauthorizedClientError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { AuthorizationServerMetadata, OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpSignIn } from '../shared/mcp.js';
import { carefulFetch, type FetchRules } from './adapters/careful-fetch.js';
import { type Callback, listenForCallback } from './adapters/sign-in-callback.js';
import type { Account, SignInFile } from './adapters/sign-in-file.js';
import { hasOwnKey, type McpServer, notSafe, type Reach, secretsOf, webAddress } from './domain/server.js';
import { withoutSecrets } from './domain/words.js';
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
    private readonly opts: { readonly times?: Partial<SignInTimes>; readonly now?: () => number } = {},
  ) {
    this.times = { ...TIMES, ...opts.times };
  }

  accounts(url: string): readonly AccountView[] {
    const at = webAddress(url);
    return this.file.accounts().filter((a) => a.url === at).map((a) => ({ id: a.id, name: a.name, expired: !a.tokens }));
  }

  /** How many accounts are kept, whether their servers are still set up or not. */
  get count(): number {
    return this.file.accounts().length;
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

  rename(id: string, name: string): boolean {
    const clean = name.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);
    if (!clean) return false;
    const found = this.file.accounts().some((a) => a.id === id);
    if (found) this.file.edit((all) => all.map((a) => (a.id === id ? { ...a, name: clean } : a)));
    return found;
  }

  /** Forget an account and its tokens. The others stay. */
  remove(id: string): boolean {
    const account = this.file.accounts().find((a) => a.id === id);
    if (!account) return false;
    for (const w of [...this.waiting.values()]) if (w.account === id) w.stop(new Canceled());
    this.file.edit((all) => all.filter((a) => a.id !== id));
    this.changed(account.url);
    return true;
  }

  removeAll(): void {
    this.close();
    const urls = new Set(this.file.accounts().map((a) => a.url));
    this.file.edit((all) => (all.length ? [] : all));
    for (const url of urls) this.changed(url);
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
    const asked = await whatItAsks(reach, this.fetchWithin({ own: Object.keys(reach.headers) }, over.signal));
    const scope = own.scopes?.join(' ') ?? asked.scope;
    const flow = new Flow(callback, state, own.clientId, scope);
    const fetchFn = this.fetchWithin(FOR_SECRETS, over.signal);
    const options = { serverUrl: reach.url, fetchFn, ...(scope ? { scope } : {}), ...(asked.resourceMetadataUrl ? { resourceMetadataUrl: asked.resourceMetadataUrl } : {}) };
    await auth(flow, options);
    over.signal.throwIfAborted();
    const { page } = flow;
    if (!page) throw new Error('The server gave no page to sign in on.');
    const unsafe = notSafe(page);
    if (unsafe) throw new Error(unsafe);

    const stopped = new Promise<never>((_, reject) => over.signal.addEventListener('abort', () => reject(over.signal.reason), { once: true }));
    stopped.catch(() => undefined);
    const timer = setTimeout(() => over.abort(new Error('Nobody finished the sign-in in the browser, so Beluga stopped waiting.')), this.times.waitMs);
    timer.unref();
    const finish = async (): Promise<boolean> => {
      try {
        const { code, iss } = await Promise.race([callback.answer, stopped]);
        flow.code = code;
        flow.checkSender(iss);
        await Promise.race([auth(flow, { ...options, authorizationCode: code }), stopped]);
        // Stopped as the tokens came: they're not kept.
        over.signal.throwIfAborted();
        this.keep(key, flow, again);
        this.changed(key);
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

  private keep(url: string, flow: Flow, again: string | undefined): void {
    const { client, given, discovery } = flow;
    if (!client || !given || !discovery) throw new Error('The server gave no token.');
    // Who signed in is all that the OpenID token is for.
    const { id_token: who, ...tokens } = given;
    this.file.edit((all) => {
      const old = all.find((a) => a.id === again && a.url === url);
      const account: Account = {
        id: old?.id ?? randomUUID(),
        url,
        name: old?.name ?? freeName(emailIn(who) ?? 'Account', all.filter((a) => a.url === url).map((a) => a.name)),
        client,
        tokens,
        ...this.ends(tokens),
        issuer: { url: discovery.authorizationServerUrl, ...(discovery.authorizationServerMetadata ? { metadata: discovery.authorizationServerMetadata } : {}), ...(discovery.resourceMetadata ? { resource: discovery.resourceMetadata.resource } : {}) },
        added: old?.added ?? this.now(),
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
    const account = this.file.accounts().find((a) => a.id === id);
    if (!account?.tokens) return undefined;
    // Another request, or another Beluga, already renewed it.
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
      const tokens = await refreshAuthorization(account.issuer.url, {
        clientInformation: account.client as OAuthClientInformationMixed,
        refreshToken: account.tokens.refresh_token,
        ...(account.issuer.metadata ? { metadata: account.issuer.metadata as unknown as AuthorizationServerMetadata } : {}),
        ...(account.issuer.resource ? { resource: account.issuer.resource } : {}),
        fetchFn: this.fetchWithin(FOR_SECRETS),
      });
      this.remember({ ...account, tokens });
      return change(({ expiresAt: _end, ...rest }) => ({ ...rest, tokens, ...this.ends(tokens) }));
    } catch (err) {
      if (err instanceof InvalidGrantError || err instanceof InvalidClientError || err instanceof UnauthorizedClientError) return refused();
      // The server is away: the sign-in may still be good.
      throw new ServerError('failed', `Its sign-in couldn’t be renewed: ${cut(withoutSecrets(reason(err), secretsIn(account)))}`);
    }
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

/** Codes and tokens go there: only on https, and not on to another address. */
const FOR_SECRETS: FetchRules = { refuse: notSafe, keepsBody: true };

/** The owner stopped it, or started another: nothing went wrong. */
class Canceled extends Error {}

/** One sign-in on its way, as the SDK asks for it. Kept in memory until it's done. */
class Flow implements OAuthClientProvider {
  page?: URL;
  client?: Account['client'];
  given?: OAuthTokens;
  discovery?: OAuthDiscoveryState;
  code?: string;
  private verifier = '';

  constructor(
    private readonly callback: Callback,
    private readonly nonce: string,
    clientId: string | undefined,
    private readonly scope: string | undefined,
  ) {
    if (clientId) this.client = { client_id: clientId };
  }

  get redirectUrl(): string {
    return this.callback.redirectUrl;
  }
  get clientMetadata(): OAuthClientProvider['clientMetadata'] {
    return { client_name: 'Beluga', redirect_uris: [this.redirectUrl], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', ...(this.scope ? { scope: this.scope } : {}) };
  }
  state = (): string => this.nonce;
  clientInformation = (): OAuthClientInformationMixed | undefined => this.client;
  saveClientInformation(client: OAuthClientInformationMixed): void {
    this.client = client as Account['client'];
  }
  /** None to reuse: this is a new sign-in. */
  tokens = (): undefined => undefined;
  saveTokens(tokens: OAuthTokens): void {
    this.given = tokens;
  }
  redirectToAuthorization(url: URL): void {
    this.page = url;
  }
  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }
  codeVerifier = (): string => this.verifier;
  /**
   * The SDK checks none of this (1.32): a server could name another service's sign-in page, and have
   * the code that service gives sent to itself. Here before Beluga registers, or asks for anything.
   */
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    const issuer = state.authorizationServerMetadata?.issuer;
    if (issuer !== undefined && !sameIssuer(issuer, state.authorizationServerUrl)) throw new Error(`Its sign-in is set up for another service (${issuer}, not ${state.authorizationServerUrl}), so Beluga stopped.`);
    const says = state.authorizationServerMetadata;
    for (const url of [state.authorizationServerUrl, says?.authorization_endpoint, says?.token_endpoint, says?.registration_endpoint]) {
      const unsafe = url === undefined ? undefined : notSafe(url);
      if (unsafe) throw new Error(unsafe);
    }
    this.discovery = state;
  }
  /** Before the code goes anywhere: the service that gave it is the one it goes to (RFC 9207). */
  checkSender(iss: string | undefined): void {
    const { authorizationServerUrl: expected = '', authorizationServerMetadata: says } = this.discovery ?? {};
    if (iss === undefined) {
      if (says && 'authorization_response_iss_parameter_supported' in says && says.authorization_response_iss_parameter_supported === true) throw new Error('The answer doesn’t say which service it came from, and this one always does, so Beluga stopped.');
    } else if (!sameIssuer(iss, expected)) throw new Error('The answer came from another service than the one you’re signing in to, so Beluga stopped.');
  }
  discoveryState = (): OAuthDiscoveryState | undefined => this.discovery;

  secrets(): string[] {
    return [this.verifier, this.nonce, ...(this.code ? [this.code] : []), ...(this.client?.client_secret ? [this.client.client_secret] : []), ...(this.given ? tokenValues(this.given) : [])];
  }
}

/** What a server says when it refuses: where to sign in, and for what. */
async function whatItAsks(reach: WebReach, fetchFn: FetchLike): Promise<{ scope?: string; resourceMetadataUrl?: URL }> {
  const hello = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'beluga', version: '1' } } };
  const headers = new Headers(reach.headers);
  headers.delete('authorization');
  headers.set('accept', 'application/json, text/event-stream');
  headers.set('content-type', 'application/json');
  const res = await fetchFn(reach.url, reach.kind === 'sse' ? { headers } : { method: 'POST', headers, body: JSON.stringify(hello) });
  void res.body?.cancel().catch(() => undefined);
  if (res.status !== 401 && res.status !== 403) return {};
  const { scope, resourceMetadataUrl } = extractWWWAuthenticateParams(res);
  return { ...(scope ? { scope } : {}), ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}) };
}

/** One authorization server, spelled with or without a slash at its end. */
function sameIssuer(a: string, b: string): boolean {
  if (!URL.canParse(a) || !URL.canParse(b)) return false;
  const [x, y] = [a, b].map((url) => new URL(url).href.replace(/\/$/, ''));
  return x === y;
}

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

const tokenValues = (t: OAuthTokens | NonNullable<Account['tokens']>): string[] => [t.access_token, t.refresh_token, t.id_token].filter((v): v is string => typeof v === 'string');
const secretsIn = (a: Account): string[] => [...(a.tokens ? tokenValues(a.tokens) : []), ...(a.client.client_secret ? [a.client.client_secret] : [])];
const needsYou = (): ServerError => new ServerError('needs-auth', 'It needs you to sign in.');
const cut = (text: string): string => (text.length > ERROR_MAX ? `${text.slice(0, ERROR_MAX - 1)}…` : text);

function reason(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === 'TimeoutError') return 'The server didn’t answer in time.';
  return err.cause instanceof Error && err.cause.message ? `${err.message}: ${err.cause.message}` : err.message || err.name;
}
