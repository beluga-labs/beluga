import { randomBytes, timingSafeEqual } from 'node:crypto';
import { type OAuthClientProvider, type OAuthDiscoveryState, auth, extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { HomeOwner } from '../member-home.js';
import type { SavedTool, ToolSignInKept, ToolsBook } from './book.js';

/**
 * Signing in to a tool on a factory, for a member whose browser is on another computer. The factory
 * does it itself, with the MCP SDK's client (discovery, registration, PKCE, the resource), and keeps
 * the tokens in the owner's home: no agent and no run ever holds one (door.ts adds it to each request).
 * The page sends the browser back to a door on the member's own computer (back-door.ts), which brings
 * the code here. A refresh token is in one store only, and one refresh runs at a time.
 */

const SIGN_IN_MS = 10 * 60_000;
const CALL_MS = 15_000;
/** An access token this near its end is renewed before it is used. */
const EARLY_MS = 60_000;

interface Pending {
  readonly redirect: string;
  readonly state: string;
  readonly at: number;
  client?: OAuthClientInformationMixed;
  discovery?: OAuthDiscoveryState;
  verifier?: string;
}

const fetchFn = (url: string | URL, init?: RequestInit): Promise<Response> => fetch(url, { ...init, signal: AbortSignal.timeout(CALL_MS) });

/** A page the member's browser may be sent to. Plain http only on a computer itself (a test's server). */
export const isSignInPage = (url: URL): boolean => url.protocol === 'https:' || (url.protocol === 'http:' && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname));

const metadata = (redirect: string): OAuthClientMetadata => ({ client_name: 'Beluga', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' });

const same = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

export class ToolSignIns {
  private readonly pending = new Map<string, Pending>();
  private readonly refreshing = new Map<string, Promise<string | undefined>>();

  constructor(
    private readonly book: ToolsBook,
    private readonly now: () => number = Date.now,
  ) {}

  /** Start: the page to open, or that the server asks for no sign-in. What it was signed in with stays until the new one is done. */
  async start(owner: HomeOwner, tool: SavedTool, redirect: string): Promise<{ readonly url: string } | { readonly connected: true }> {
    if (tool.config.kind !== 'web') throw new Error(`${tool.label} is a program: it has no sign-in page.`);
    const serverUrl = tool.config.url;
    const asked = await this.asks(serverUrl);
    if (!asked) return { connected: true };
    const key = keyOf(owner, tool.id);
    const p: Pending = { redirect, state: randomBytes(24).toString('base64url'), at: this.now() };
    let page: URL | undefined;
    await auth(this.starting(p, (url) => (page = url)), { serverUrl, ...asked, fetchFn }).catch((err: unknown) => {
      // The server's own words may hold anything: only what kind of no it was is told.
      const closed = /registration|register/i.test(err instanceof Error ? err.message : '');
      throw new Error(closed ? `${tool.label} only takes sign-ins from apps it knows, and Beluga on a factory isn’t one yet.` : `${tool.label} didn’t give a page to sign in on. Try again later.`);
    });
    if (!page || !isSignInPage(page)) throw new Error(`${tool.label} gave no page to sign in on.`);
    this.pending.set(key, p);
    return { url: page.href };
  }

  /** The page's answer, brought back by the member's own computer. Good once, for the sign-in that was started. */
  async finish(owner: HomeOwner, tool: SavedTool, back: { readonly code: string; readonly state: string }): Promise<void> {
    const key = keyOf(owner, tool.id);
    const p = this.pending.get(key);
    if (!p || tool.config.kind !== 'web' || this.now() - p.at > SIGN_IN_MS || !same(back.state, p.state)) throw new Error('No sign-in is waiting for that answer. Start it again.');
    this.pending.delete(key);
    let tokens: OAuthTokens | undefined;
    const provider = { ...this.starting(p, () => undefined), saveTokens: (t: OAuthTokens) => void (tokens = t) };
    await auth(provider, { serverUrl: tool.config.url, authorizationCode: back.code, fetchFn });
    // Removed while the page was open: nothing is kept.
    this.book.need(owner, tool.id);
    if (!tokens || !p.client) throw new Error('The sign-in gave nothing to sign in with. Start it again.');
    this.book.setSignIn(owner, tool.id, { client: { ...p.client }, tokens: { ...tokens }, redirect: p.redirect, at: this.now(), ...(p.discovery ? { discovery: p.discovery } : {}) });
  }

  /** The token for a request now, renewed when it is near its end or was `refused`. None: not signed in (any more). */
  async bearer(owner: HomeOwner, tool: SavedTool, refused?: string): Promise<string | undefined> {
    const kept = this.book.secret(owner, tool.id).signIn;
    if (!kept) return undefined;
    const { access_token: token, expires_in, refresh_token } = kept.tokens as OAuthTokens;
    const ends = expires_in === undefined ? Infinity : kept.at + Number(expires_in) * 1000;
    // Another request renewed it meanwhile.
    const good = refused === undefined ? ends - this.now() > EARLY_MS : refused !== token;
    if (good) return token;
    if (!refresh_token) return refused === undefined && ends > this.now() ? token : undefined;
    const key = keyOf(owner, tool.id);
    const going = this.refreshing.get(key) ?? this.refresh(owner, tool, kept).finally(() => this.refreshing.delete(key));
    this.refreshing.set(key, going);
    return going;
  }

  /** Signed out here at once; the server hears it when it takes that. */
  async forget(owner: HomeOwner, tool: SavedTool): Promise<void> {
    this.pending.delete(keyOf(owner, tool.id));
    const kept = this.book.secret(owner, tool.id).signIn;
    if (!kept) return;
    this.book.setSignIn(owner, tool.id, undefined);
    await revoke(kept).catch(() => undefined);
  }

  /** How the server asks for a sign-in; undefined: it answers without one. Some greet anyone and refuse only their tools. */
  private async asks(serverUrl: string): Promise<{ readonly resourceMetadataUrl?: URL; readonly scope?: string } | undefined> {
    const call = async (method: string, params: unknown, more: Readonly<Record<string, string>> = {}): Promise<Response> => {
      const res = await fetchFn(serverUrl, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...more }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      await res.body?.cancel();
      return res;
    };
    const hello = await call('initialize', { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'Beluga', version: '1' } });
    const session = hello.headers.get('mcp-session-id');
    const res = hello.ok ? await call('tools/list', {}, { 'mcp-protocol-version': LATEST_PROTOCOL_VERSION, ...(session ? { 'mcp-session-id': session } : {}) }) : hello;
    if (hello.ok && res.status !== 401) return undefined;
    const { resourceMetadataUrl, scope } = res.status === 401 ? extractWWWAuthenticateParams(res) : {};
    return { ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}), ...(scope ? { scope } : {}) };
  }

  private starting(p: Pending, open: (url: URL) => void): OAuthClientProvider {
    return {
      redirectUrl: p.redirect,
      clientMetadata: metadata(p.redirect),
      state: () => p.state,
      clientInformation: () => p.client,
      saveClientInformation: (c) => void (p.client = c),
      // Never the ones of a sign-in before: this one starts from nothing.
      tokens: () => undefined,
      saveTokens: () => undefined,
      redirectToAuthorization: open,
      saveCodeVerifier: (v) => void (p.verifier = v),
      codeVerifier: () => p.verifier ?? '',
      discoveryState: () => p.discovery,
      saveDiscoveryState: (d) => void (p.discovery = d),
    };
  }

  private async refresh(owner: HomeOwner, tool: SavedTool, kept: ToolSignInKept): Promise<string | undefined> {
    if (tool.config.kind !== 'web') return undefined;
    let tokens: OAuthTokens | undefined;
    let dead = false;
    const provider: OAuthClientProvider = {
      redirectUrl: kept.redirect,
      clientMetadata: metadata(kept.redirect),
      clientInformation: () => (dead ? undefined : (kept.client as OAuthClientInformationMixed)),
      // A server that forgot this client needs a new sign-in: never a new registration behind the owner's back.
      saveClientInformation: () => {
        throw new Error('Sign in again');
      },
      tokens: () => (dead ? undefined : (kept.tokens as OAuthTokens)),
      saveTokens: (t) => void (tokens = t),
      redirectToAuthorization: () => undefined,
      saveCodeVerifier: () => undefined,
      codeVerifier: () => '',
      discoveryState: () => kept.discovery as OAuthDiscoveryState | undefined,
      invalidateCredentials: () => void (dead = true),
    };
    await auth(provider, { serverUrl: tool.config.url, fetchFn }).catch(() => undefined);
    // Signed out or signed in anew meanwhile: that one counts.
    const now = this.book.secret(owner, tool.id).signIn;
    if (!now || now.tokens.access_token !== kept.tokens.access_token) return now?.tokens.access_token;
    if (tokens) {
      this.book.setSignIn(owner, tool.id, { ...kept, tokens: { ...tokens }, at: this.now() });
      return tokens.access_token;
    }
    // The server says it is over: it asks for a new sign-in. A server that only didn't answer keeps it.
    if (dead) this.book.setSignIn(owner, tool.id, undefined);
    return undefined;
  }
}

const keyOf = (owner: HomeOwner, id: string): string => `${owner} ${id}`;

/** RFC 7009, where the server names an address for it. */
async function revoke(kept: ToolSignInKept): Promise<void> {
  const about = (kept.discovery as OAuthDiscoveryState | undefined)?.authorizationServerMetadata as { revocation_endpoint?: string } | undefined;
  if (!about?.revocation_endpoint || !isSignInPage(new URL(about.revocation_endpoint))) return;
  const { client_id, client_secret } = kept.client as { client_id?: string; client_secret?: string };
  const token = typeof kept.tokens.refresh_token === 'string' ? kept.tokens.refresh_token : kept.tokens.access_token;
  await fetchFn(about.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, ...(client_id ? { client_id } : {}), ...(client_secret ? { client_secret } : {}) }) });
}
