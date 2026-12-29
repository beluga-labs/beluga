import { auth, extractWWWAuthenticateParams, type OAuthClientProvider, type OAuthDiscoveryState, refreshAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import { InvalidClientError, InvalidGrantError, UnauthorizedClientError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { AuthorizationServerMetadata, OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { FetchRules } from './adapters/careful-fetch.js';
import { notSafe } from './domain/server.js';

/**
 * How Beluga signs in to a web MCP server, wherever it runs: on your computer (sign-ins.ts) and on a
 * factory for each member (factory/tools/oauth.ts). The page, the code it brings back, the refresh and
 * the goodbye. Who the sign-in belongs to and where it is kept is each caller's own.
 */

/** Codes and tokens go there: only on https, and not on to another address. */
export const FOR_SECRETS: FetchRules = { refuse: notSafe, keepsBody: true };

/** What a server says when it refuses: where to sign in, and for what. */
export interface Asked {
  readonly scope?: string;
  readonly resourceMetadataUrl?: URL;
}

export interface SignInServer {
  readonly url: string;
  readonly kind?: 'http' | 'sse';
  /** Headers of its settings. An Authorization there never goes along. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** One sign-in on its way, as the SDK asks for it. Kept in memory until it's done. */
export class SignInFlow implements OAuthClientProvider {
  page?: URL;
  client?: OAuthClientInformationMixed & Record<string, unknown>;
  given?: OAuthTokens;
  discovery?: OAuthDiscoveryState;
  private code?: string;
  private verifier = '';

  constructor(
    /** Where the page sends the browser back to. */
    readonly redirectUrl: string,
    readonly nonce: string,
    private readonly own: { readonly clientId?: string; readonly scope?: string } = {},
  ) {
    if (own.clientId) this.client = { client_id: own.clientId };
  }

  get clientMetadata(): OAuthClientProvider['clientMetadata'] {
    return { client_name: 'Beluga', redirect_uris: [this.redirectUrl], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', ...(this.own.scope ? { scope: this.own.scope } : {}) };
  }
  state = (): string => this.nonce;
  clientInformation = (): OAuthClientInformationMixed | undefined => this.client;
  saveClientInformation(client: OAuthClientInformationMixed): void {
    this.client = { ...client };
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
    const says = state.authorizationServerMetadata;
    if (says?.issuer !== undefined && !sameIssuer(says.issuer, state.authorizationServerUrl)) throw new Error(`Its sign-in is set up for another service (${says.issuer}, not ${state.authorizationServerUrl}), so Beluga stopped.`);
    for (const url of [state.authorizationServerUrl, says?.authorization_endpoint, says?.token_endpoint, says?.registration_endpoint]) {
      const unsafe = url === undefined ? undefined : notSafe(url);
      if (unsafe) throw new Error(unsafe);
    }
    this.discovery = state;
  }
  discoveryState = (): OAuthDiscoveryState | undefined => this.discovery;

  /** The page to open for the owner. */
  async open(server: SignInServer, asked: Asked, fetchFn: FetchLike): Promise<URL> {
    await auth(this, this.options(server, asked, fetchFn));
    if (!this.page) throw new Error('The server gave no page to sign in on.');
    const unsafe = notSafe(this.page);
    if (unsafe) throw new Error(unsafe);
    return this.page;
  }

  /** The code the browser brought back, for tokens. */
  async finish(server: SignInServer, asked: Asked, code: string, fetchFn: FetchLike): Promise<void> {
    this.code = code;
    await auth(this, { ...this.options(server, asked, fetchFn), authorizationCode: code });
  }

  /** Before the code goes anywhere: the service that gave it is the one it goes to (RFC 9207). `told`: whether whoever brings the answer says who sent it. */
  checkSender(iss: string | undefined, told = true): void {
    const { authorizationServerUrl: expected = '', authorizationServerMetadata: says } = this.discovery ?? {};
    if (iss === undefined) {
      if (told && says && 'authorization_response_iss_parameter_supported' in says && says.authorization_response_iss_parameter_supported === true) throw new Error('The answer doesn’t say which service it came from, and this one always does, so Beluga stopped.');
    } else if (!sameIssuer(iss, expected)) throw new Error('The answer came from another service than the one you’re signing in to, so Beluga stopped.');
  }

  secrets(): string[] {
    const secret = this.client?.client_secret;
    return [this.verifier, this.nonce, ...(this.code ? [this.code] : []), ...(typeof secret === 'string' ? [secret] : []), ...(this.given ? tokenValues(this.given) : [])];
  }

  private options(server: SignInServer, asked: Asked, fetchFn: FetchLike): Parameters<typeof auth>[1] {
    const scope = this.own.scope;
    return { serverUrl: server.url, fetchFn, ...(scope ? { scope } : {}), ...(asked.resourceMetadataUrl ? { resourceMetadataUrl: asked.resourceMetadataUrl } : {}) };
  }
}

/** How the server asks for a sign-in. Undefined: it answers without one. Some greet anyone and refuse only their tools. */
export async function whatItAsks(server: SignInServer, fetchFn: FetchLike): Promise<Asked | undefined> {
  const headers = new Headers(server.headers);
  headers.delete('authorization');
  headers.set('accept', 'application/json, text/event-stream');
  headers.set('content-type', 'application/json');
  const ask = async (init: RequestInit): Promise<Response> => {
    const res = await fetchFn(server.url, init);
    void res.body?.cancel().catch(() => undefined);
    return res;
  };
  const post = (method: string, params: unknown, more: Readonly<Record<string, string>> = {}): Promise<Response> => ask({ method: 'POST', headers: { ...Object.fromEntries(headers), ...more }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const hello = server.kind === 'sse' ? await ask({ headers }) : await post('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'beluga', version: '1' } });
  const session = hello.headers.get('mcp-session-id');
  const res = hello.ok && server.kind !== 'sse' ? await post('tools/list', {}, { 'mcp-protocol-version': PROTOCOL, ...(session ? { 'mcp-session-id': session } : {}) }) : hello;
  const refuses = res.status === 401 || res.status === 403;
  if (hello.ok && !refuses) return undefined;
  const { scope, resourceMetadataUrl } = refuses ? extractWWWAuthenticateParams(res) : {};
  return { ...(scope ? { scope } : {}), ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}) };
}
const PROTOCOL = '2025-06-18';

/** What a refresh needs, so it takes no new discovery. */
export interface Renewable {
  readonly client: Readonly<Record<string, unknown>>;
  readonly refreshToken: string;
  readonly issuer: { readonly url: string; readonly metadata?: Readonly<Record<string, unknown>>; readonly resource?: string };
}

/** New tokens for a refresh token. 'refused': the server ended this sign-in. Throws when it only didn't answer: the sign-in may still be good. */
export async function renewTokens({ client, refreshToken, issuer }: Renewable, fetchFn: FetchLike): Promise<OAuthTokens | 'refused'> {
  try {
    return await refreshAuthorization(issuer.url, {
      clientInformation: client as unknown as OAuthClientInformationMixed,
      refreshToken,
      ...(issuer.metadata ? { metadata: issuer.metadata as unknown as AuthorizationServerMetadata } : {}),
      ...(issuer.resource ? { resource: issuer.resource } : {}),
      fetchFn,
    });
  } catch (err) {
    if (err instanceof InvalidGrantError || err instanceof InvalidClientError || err instanceof UnauthorizedClientError) return 'refused';
    throw err;
  }
}

/** Tells the server that a sign-in is over (RFC 7009), where it names an address for that. */
export async function revokeTokens({ client, token, issuer }: { readonly client: Readonly<Record<string, unknown>>; readonly token: string; readonly issuer: Renewable['issuer'] }, fetchFn: FetchLike): Promise<void> {
  const to = issuer.metadata?.revocation_endpoint;
  if (typeof to !== 'string' || notSafe(to)) return;
  const own = Object.fromEntries(['client_id', 'client_secret'].flatMap((k) => (typeof client[k] === 'string' ? [[k, client[k] as string]] : [])));
  await fetchFn(to, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, ...own }) });
}

/** Where a sign-in's tokens come from, to keep with them. */
export const issuerOf = (d: OAuthDiscoveryState): Renewable['issuer'] => ({ url: d.authorizationServerUrl, ...(d.authorizationServerMetadata ? { metadata: { ...d.authorizationServerMetadata } } : {}), ...(d.resourceMetadata ? { resource: d.resourceMetadata.resource } : {}) });

export const tokenValues = (t: Readonly<Record<string, unknown>> | OAuthTokens): string[] => [t.access_token, t.refresh_token, t.id_token].filter((v): v is string => typeof v === 'string');

/** One authorization server, spelled with or without a slash at its end. */
function sameIssuer(a: string, b: string): boolean {
  if (!URL.canParse(a) || !URL.canParse(b)) return false;
  const [x, y] = [a, b].map((url) => new URL(url).href.replace(/\/$/, ''));
  return x === y;
}
