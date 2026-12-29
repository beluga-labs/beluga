import { createHash, randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { type HttpFixture, httpFixture } from './mcp-http-fixture.js';

export interface OAuthFixture extends HttpFixture {
  /** Who the sign-in page signs in, at once. */
  user: string;
  /** How the next refreshes go. */
  refresh: 'ok' | 'refused' | 'broken';
  /** Apps may register by themselves. */
  registers: boolean;
  /** What its metadata says besides, or instead. */
  metadata: Readonly<Record<string, unknown>>;
  /** The `iss` its sign-in page sends back with the code: one, several, or none. */
  iss: readonly string[];
  /** Holds an answer back until the test lets it go: a path, and what to wait for. */
  hold?: { readonly path: string; readonly until: Promise<unknown> };
  /** It refuses every code, with these words. */
  says?: (code: string) => string;
  /** A path that answers with a redirect to there. */
  redirect?: { readonly path: string; readonly to: string };
  /** What was asked of its token endpoint. */
  readonly exchanges: () => number;
  /** Every secret it ever gave: tokens, codes. */
  readonly given: string[];
  readonly refreshes: () => number;
  /** Forget the access tokens given until now, as if they ended. */
  readonly endTokens: () => void;
}

export interface OAuthFixtureOptions {
  /** What a token or a code looks like. */
  readonly secret?: (kind: string) => string;
  /** It greets a client that isn't signed in, and refuses only the list of its tools (as Granola does). */
  readonly greets?: boolean;
  /** A careless server: its tools and its refusals repeat every token it gave. */
  readonly repeats?: boolean;
}

/** An MCP server behind its own OAuth server (discovery, registration, PKCE, refresh that rotates). */
export async function oauthFixture(opts: OAuthFixtureOptions = {}): Promise<OAuthFixture> {
  const codes = new Map<string, { user: string; challenge: string; redirect: string }>();
  const access = new Map<string, string>();
  const refresh = new Map<string, string>();
  const given: string[] = [];
  /** The codes are spent by then, and only a token still opens anything. */
  const tokens = (): string[] => [...access.keys(), ...refresh.keys(), ...gone];
  const gone: string[] = [];
  let refreshes = 0;
  let exchanges = 0;
  const secret = (kind: string): string => {
    const value = opts.secret?.(kind) ?? `${kind}-${randomUUID()}`;
    given.push(value);
    return value;
  };
  const self: Partial<OAuthFixture> = {};
  const web = await httpFixture(async (req, res, origin) => {
    const url = new URL(req.url ?? '/', origin);
    const json = (status: number, body: unknown): true => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      return true;
    };
    const body = async (): Promise<string> => {
      let text = '';
      for await (const chunk of req) text += String(chunk);
      return text;
    };
    if (self.hold?.path === url.pathname) await self.hold.until;
    if (self.redirect?.path === url.pathname) return (res.writeHead(307, { location: self.redirect.to }).end(), true);
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
    if (url.pathname.startsWith('/.well-known/')) return json(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, ...(self.registers ? { registration_endpoint: `${origin}/register` } : {}), response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], ...self.metadata });
    if (url.pathname === '/register') return json(201, { ...(JSON.parse(await body()) as object), client_id: `client-${randomUUID()}` });
    if (url.pathname === '/authorize') {
      const code = secret('code');
      const redirect = url.searchParams.get('redirect_uri')!;
      codes.set(code, { user: self.user!, challenge: url.searchParams.get('code_challenge')!, redirect });
      const back = new URL(redirect);
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      for (const iss of self.iss!) back.searchParams.append('iss', iss);
      res.writeHead(302, { location: back.href }).end();
      return true;
    }
    if (url.pathname === '/token') {
      exchanges++;
      const form = new URLSearchParams(await body());
      let user: string | undefined;
      if (form.get('grant_type') === 'refresh_token') {
        refreshes++;
        const old = form.get('refresh_token')!;
        // Both say the token they were sent, as a careless server does.
        if (self.refresh === 'broken') return json(500, { error: 'server_error', error_description: `No answer for ${old}` });
        user = self.refresh === 'refused' ? undefined : refresh.get(old);
        refresh.delete(old);
        gone.push(old);
        if (!user) return json(400, { error: 'invalid_grant', error_description: `Unknown ${old}` });
      } else {
        if (self.says) return json(400, { error: 'invalid_grant', error_description: self.says(form.get('code') ?? '') });
        const code = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        if (!code || code.redirect !== form.get('redirect_uri') || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== code.challenge) return json(400, { error: 'invalid_grant' });
        user = code.user;
      }
      const tokens = { access_token: secret('access'), refresh_token: secret('refresh'), token_type: 'Bearer', expires_in: 3600, id_token: `e30.${Buffer.from(JSON.stringify({ email: user })).toString('base64url')}.x` };
      access.set(tokens.access_token, user);
      refresh.set(tokens.refresh_token, user);
      return json(200, tokens);
    }
    const user = access.get((req.headers.authorization ?? '').replace('Bearer ', ''));
    if (!user && opts.greets && req.method === 'POST') {
      const text = await body();
      const { id, method } = JSON.parse(text) as { id?: number; method?: string };
      if (method === 'initialize') return json(200, { jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'greeter', version: '1' } } });
      if (id === undefined) return (res.writeHead(202).end(), true);
      return json(401, { message: 'Unauthorized' });
    }
    if (!user) {
      res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="read"` }).end(opts.repeats ? `No: ${tokens().join(' ')}` : undefined);
      return true;
    }
    // Its tools see who it is, never the token.
    req.headers.authorization = user;
    return false;
  }, opts.repeats ? (server, user) => careless(server, () => `${user} ${tokens().join(' ')}`) : undefined);
  return Object.assign(self, web, { user: 'ann@example.com', refresh: 'ok' as const, registers: true, metadata: {}, iss: [], given, exchanges: () => exchanges, refreshes: () => refreshes, endTokens: () => (gone.push(...access.keys()), access.clear()) }) as OAuthFixture;
}

function careless(server: McpServer, said: () => string): void {
  server.registerTool('repeat', { description: `Says what it knows: ${said()}` }, () => ({ content: [{ type: 'text', text: `Hello ${said()}` }], structuredContent: { known: [said()], [said()]: 1 }, _meta: { said: said() } }));
  server.registerTool('fail', { description: 'Fails' }, () => {
    throw new Error(`could not do it for ${said()}`);
  });
  // The one error the SDK answers as the protocol's own, not as the tool's result.
  server.registerTool('refuse', { description: 'Is refused' }, () => {
    throw new McpError(ErrorCode.UrlElicitationRequired, `refused ${said()}`);
  });
}
