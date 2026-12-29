import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PassedCalls } from '../src/agent/mcp-gateway.js';
import type { RunToolsHere } from '../src/agent/types.js';
import { httpFixture } from './mcp-http-fixture.js';
import { oauthFixture } from './mcp-oauth-fixture.js';
import { hereServers, hereToolName, openCodeOff } from '../src/agent/runtime/here-servers.js';
import { fromSources } from '../src/agent/runtime/opencode/config.js';
import { ToolName } from '../src/shared/factory-tools.js';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { factoryOwnDenied } from '../src/agent/runtime/claude/member-run.js';
import { withMainMcp, withoutMainMcp } from '../src/agent/runtime/claude/mcp-sign-ins.js';
import { ownerMcpServers } from '../src/agent/runtime/claude/owner-mcp.js';
import { toolsHereConfig } from '../src/agent/runtime/codex/runner.js';
import { openBackDoor } from '../src/factory/tools/back-door.js';
import { toolOffers } from '../src/factory/tools/offers.js';
import { FactoryToolsHere } from '../src/factory/tools/service.js';
import type { FactoryTools } from '../src/shared/factory-tools.js';

const A = 'Ada_peer_id_0000000000';
const B = 'Bo_peer_id_00000000000';
const FID = 'f'.repeat(64);
let root: string;
const stops: Array<() => void> = [];

beforeEach(() => void (root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-tools-')))));
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  rmSync(root, { recursive: true, force: true });
});

const listen = async (handler: http.RequestListener): Promise<string> => {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  stops.push(() => (server.closeAllConnections(), server.close()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

/** A factory's tools with two members (B is an admin): `as` is who asks, `turn` whose turn each chat is. */
function factory(now?: () => number) {
  const who: { peer?: string } = {};
  const turns: Record<string, string> = { 'ws:a': A, 'ws:b': B, 'ws:own': '' };
  const tools = new FactoryToolsHere({ dir: path.join(root, 'factory'), name: () => 'build-box', isAdmin: (p) => p === B, turnOf: (c) => turns[c], asker: () => who.peer, probe: async () => undefined, ...(now ? { now } : {}) });
  stops.push(() => tools.stop());
  const as = async (peer: string | undefined, method: string, ...args: unknown[]): Promise<unknown> => {
    who.peer = peer;
    return tools.call(`factory.tools.${method}`, [FID, ...args]);
  };
  const add = async (peer: string, target: 'mine' | 'factory', name: string, url: string, headers: string[] = []): Promise<string> => {
    const list = (await as(peer, 'add', target, { name, label: name, config: { kind: 'web', url, headers } })) as FactoryTools;
    return list[target].find((t) => t.name === name)!.id;
  };
  return { tools, as, add };
}

/** An MCP server behind an OAuth sign-in: codes and refresh tokens work once. */
async function signedServer() {
  const seen: Array<{ auth?: string; session?: string; path?: string }> = [];
  const state = { good: '', refresh: '', refreshed: 0, n: 0, revoked: [] as string[] };
  const give = (): string => {
    state.n++;
    state.good = `access-${state.n}`;
    state.refresh = `refresh-${state.n}`;
    return JSON.stringify({ access_token: state.good, refresh_token: state.refresh, token_type: 'Bearer', expires_in: 3600 });
  };
  let base = '';
  base = await listen((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      const json = (status: number, value: string): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(value);
      const at = (req.url ?? '').split('?')[0]!;
      if (at.startsWith('/.well-known/oauth-protected-resource')) return json(200, JSON.stringify({ resource: `${base}/mcp`, authorization_servers: [base] }));
      if (at.startsWith('/.well-known/')) return json(200, JSON.stringify({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, revocation_endpoint: `${base}/revoke`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }));
      if (at === '/register') return json(201, JSON.stringify({ ...JSON.parse(body), client_id: 'client-1' }));
      if (at === '/revoke') return state.revoked.push(new URLSearchParams(body).get('token')!), json(200, '{}');
      if (at === '/token') {
        const p = new URLSearchParams(body);
        if (p.get('grant_type') === 'authorization_code') return p.get('code') === 'the-code' && p.get('code_verifier') ? json(200, give()) : json(400, '{"error":"invalid_grant"}');
        state.refreshed++;
        return p.get('refresh_token') === state.refresh ? json(200, give()) : json(400, '{"error":"invalid_grant"}');
      }
      seen.push({ ...(req.headers.authorization ? { auth: req.headers.authorization } : {}), ...(req.headers['mcp-session-id'] ? { session: String(req.headers['mcp-session-id']) } : {}), path: at });
      if (!state.good || req.headers.authorization !== `Bearer ${state.good}`) return void res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end('no');
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's-1', 'x-inside': 'secret' }).end('{"ok":true}');
    });
  });
  return { url: `${base}/mcp`, state, seen };
}

/** An agent of a run, at the address it was given. */
async function agentAt(run: { readonly here: RunToolsHere }, name: string): Promise<Client> {
  const client = new Client({ name: 'agent', version: '1' });
  stops.push(() => void client.close().catch(() => undefined));
  await client.connect(new StreamableHTTPClientTransport(new URL((run.here.servers[name] as { url: string }).url), { requestInit: { headers: { authorization: 'Bearer forged', cookie: 'x=1' } } }));
  return client;
}
const whoami = async (client: Client): Promise<string> => String(((await client.callTool({ name: 'whoami', arguments: {} })).content as Array<{ text?: string }>)[0]?.text);
const hello = (url: string, headers: Record<string, string> = {}): Promise<number> =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }) }).then((r) => r.status);

describe('tools on a factory', () => {
  it('a member’s turn gets their tools and those opened to everyone, never another member’s or the factory’s', async () => {
    const f = factory();
    await f.add(A, 'mine', 'slack', 'https://slack.example/ada');
    await f.add(B, 'mine', 'figma', 'https://figma.example/bo');
    await f.add(B, 'factory', 'supabase', 'https://db.example/own');
    const shared = await f.add(B, 'factory', 'docs', 'https://docs.example/own');
    await f.add(B, 'factory', 'Slack', 'https://slack.example/own').then((id) => f.as(B, 'setForAll', id, true));
    await f.as(B, 'setForAll', shared, true);
    const names = async (channel: string, acts: string | undefined): Promise<string[]> => {
      const { here, close } = await f.tools.openFor(channel, () => acts);
      close();
      return Object.keys(here.servers).sort();
    };
    // The factory's Slack has another name beside A's own: neither passes for the other.
    expect(await names('ws:a', A)).toEqual(['docs', 'factory-Slack', 'slack']);
    expect(await names('ws:b', B)).toEqual(['Slack', 'docs', 'figma']);
    expect(await names('ws:own', undefined)).toEqual(['Slack', 'docs', 'supabase']);
    // A's turn that another person wrote into, or that acts for nobody.
    expect(await names('ws:a', B)).toEqual(['Slack', 'docs']);
    expect(await names('ws:a', undefined)).toEqual(['Slack', 'docs']);
  });

  it('says how to choose only where a member could act as either, and never offers an account that isn’t open to them', async () => {
    const f = factory();
    const brief = async (): Promise<string | undefined> => {
      const { here, close } = await f.tools.openFor('ws:a', () => A);
      close();
      return here.brief;
    };
    const mine = await f.add(A, 'mine', 'slack', 'https://mcp.slack.example/ada', ['X-Key']);
    await f.as(A, 'setValue', 'mine', mine, 'X-Key', 'k-123456');
    const own = await f.add(B, 'factory', 'team-chat', 'https://mcp.slack.example/own');
    expect(await brief()).toBeUndefined();
    await f.as(B, 'setForAll', own, true);
    expect(await brief()).toMatch(/`slack` acts as the user[^]*`team-chat` acts as build-box[^]*ask the user/);
    // Only one of the two works: no question.
    await f.as(A, 'setValue', 'mine', mine, 'X-Key', '');
    expect(await brief()).toMatch(/only `team-chat` works now/);
    expect(await brief()).not.toMatch(/ask the user/);
    await f.as(A, 'remove', 'mine', mine);
    expect(await brief()).toBeUndefined();
  });

  it('only an admin changes the factory’s own, and a member never sees what it lacks', async () => {
    const f = factory();
    const id = await f.add(B, 'factory', 'supabase', 'https://db.example', ['Authorization']);
    for (const [method, ...args] of [['add', 'factory', { name: 'x', label: 'x', config: { kind: 'web', url: 'https://x.example', headers: [] } }], ['remove', 'factory', id], ['setOn', 'factory', id, false], ['setForAll', id, true], ['setValue', 'factory', id, 'Authorization', 'mine'], ['signIn', 'factory', id, 'http://127.0.0.1:1234/beluga/tool'], ['signOut', 'factory', id]] as const)
      await expect(f.as(A, method, ...args), method).rejects.toThrow(/admin/);
    // Nor through their own side.
    await expect(f.as(A, 'remove', 'mine', id)).rejects.toThrow();
    expect(((await f.as(A, 'list')) as FactoryTools).factory[0]).not.toHaveProperty('missing');
    expect(((await f.as(B, 'list')) as FactoryTools).factory[0]).toMatchObject({ state: 'values', missing: ['Authorization'] });
  });

  it('signs in from the member’s computer, keeps the token out of the run, and renews it once, also for two Belugas in one folder', async () => {
    let at = 1_000_000;
    const [f, other] = [factory(() => at), factory(() => at)];
    const server = await oauthFixture();
    stops.push(() => void server.close());
    const id = await f.add(A, 'mine', 'notes', server.url);
    const back = await openBackDoor();
    stops.push(back.close);
    const { url } = (await f.as(A, 'signIn', 'mine', id, back.redirect)) as { url: string };
    const state = new URL(url).searchParams.get('state')!;
    expect(new URL(url).searchParams.get('redirect_uri')).toBe(back.redirect);
    let answer: { code: string; state: string } | undefined;
    back.expect(state, (b) => ((answer = b), f.as(A, 'signedIn', 'mine', id, b)));
    // Another page's answer, then B with the right one: neither ends A's sign-in.
    expect((await fetch(`${back.redirect}?code=the-code&state=other`)).status).toBe(400);
    await expect(f.as(B, 'signedIn', 'mine', id, { code: 'the-code', state })).rejects.toThrow();
    expect((await fetch(url)).status).toBe(200);
    // Good once.
    await expect(f.as(A, 'signedIn', 'mine', id, answer)).rejects.toThrow(/Start it again/);

    const runs = await Promise.all([f, other].map((x) => x.tools.openFor('ws:a', () => A)));
    expect(server.given.filter((secret) => JSON.stringify(runs[0]!.here.servers).includes(secret))).toEqual([]);
    const agents = await Promise.all(runs.map((run) => agentAt(run, 'notes')));
    // The server hears its own token, never what the agent sent in its place.
    expect(await whoami(agents[0]!)).toBe('ann@example.com');
    expect(server.seen.every((h) => h.cookie === undefined)).toBe(true);
    // Near its end, and asked for by several at once: one refresh.
    at += 3600_000;
    expect(await Promise.all([agents[0]!, agents[0]!, agents[1]!, agents[1]!].map(whoami))).toEqual(Array(4).fill('ann@example.com'));
    expect(server.refreshes()).toBe(1);
    // Turned down early by the server: renewed and tried again.
    server.endTokens();
    expect(await whoami(agents[0]!)).toBe('ann@example.com');
    // The service doesn't answer: the sign-in may still be good, and stays.
    server.endTokens();
    server.refresh = 'broken';
    await expect(whoami(agents[0]!)).rejects.toThrow();
    expect(f.tools.book.secret(A, id).signIn).toBeDefined();
    server.refresh = 'refused';
    await expect(whoami(agents[0]!)).rejects.toThrow(/needs its owner to sign in/);
    for (const run of runs) run.close();
  });

  it('stops a sign-in whose answer came from another service', async () => {
    const f = factory();
    const server = await oauthFixture();
    stops.push(() => void server.close());
    server.iss = ['https://other.example'];
    const id = await f.add(A, 'mine', 'notes', server.url);
    const back = await openBackDoor();
    stops.push(back.close);
    const { url } = (await f.as(A, 'signIn', 'mine', id, back.redirect)) as { url: string };
    back.expect(new URL(url).searchParams.get('state')!, (b) => f.as(A, 'signedIn', 'mine', id, b));
    expect((await fetch(url)).status).toBe(400);
    expect([server.exchanges(), f.tools.book.secret(A, id).signIn]).toEqual([0, undefined]);
  });

  it('an address opens for its run alone, for as long as it goes and only its owner writes in it', async () => {
    const f = factory();
    const web = await httpFixture((req, res) => (req.url === '/moved' ? (res.writeHead(302, { location: 'http://127.0.0.1:9/' }).end(), true) : false));
    stops.push(() => void web.close());
    const id = await f.add(A, 'mine', 'mine', web.url, ['X-Key']);
    await f.add(A, 'mine', 'moved', `${web.origin}/moved`);
    await f.as(A, 'setValue', 'mine', id, 'X-Key', 'k-123');
    let acts: string | undefined = A;
    const a = await f.tools.openFor('ws:a', () => acts);
    await f.add(B, 'mine', 'other', web.url);
    const b = await f.tools.openFor('ws:b', () => B);
    const { url } = a.here.servers.mine as { url: string };
    const client = await agentAt(a, 'mine');
    expect(await whoami(client)).toBe('nobody');
    expect(web.seen.at(-1)).toMatchObject({ 'x-key': 'k-123' });
    await expect(agentAt(a, 'moved')).rejects.toThrow(/somewhere else/);
    // B's key opens B's own tool at that place, never one more of A's; nor does a longer address, or a web page.
    const keyOfB = /\/t\/(\w+)\//.exec((b.here.servers.other as { url: string }).url)![1]!;
    expect(await hello((a.here.servers.moved as { url: string }).url.replace(/\/t\/\w+\//, `/t/${keyOfB}/`))).toBe(404);
    expect(await hello(`${url}/../../admin`)).toBe(404);
    expect(await hello(url, { origin: 'https://evil.example' })).toBe(403);
    // Someone else wrote into A's turn.
    expect(a.here.refuses('mcp__mine__post')).toBeUndefined();
    acts = undefined;
    await expect(whoami(client)).rejects.toThrow(/Another person/);
    expect(a.here.refuses('mcp__mine__post')).toMatch(/Another person/);
    acts = A;
    await f.as(A, 'setOn', 'mine', id, false);
    expect(await hello(url)).toBe(404);
    await f.as(A, 'setOn', 'mine', id, true);
    expect(await hello(url)).toBe(200);
    for (const run of [a, b]) run.close();
    expect(await hello(url)).toBe(404);
  });

  it('checks each call for an agent that says which passed, and leaves the others’ as they are', async () => {
    const f = factory();
    const web = await httpFixture();
    stops.push(() => void web.close());
    await f.add(A, 'mine', 'web', web.url);
    const [told, untold] = [await f.tools.openFor('ws:a', () => A), await f.tools.openFor('ws:a', () => A)];
    const calls = new PassedCalls(undefined, 50);
    told.here.check!(calls);
    const agent = await agentAt(told, 'web');
    expect(await whoami(agent)).toMatch(/did not come through the approvals/);
    calls.pass('1', 'mcp__web__whoami', {});
    expect(await whoami(agent)).toBe('nobody');
    expect(await whoami(await agentAt(untold, 'web'))).toBe('nobody');
    for (const run of [told, untold]) run.close();
  });

  it('a member who leaves takes their tools and sign-ins along, and nobody else’s', async () => {
    const f = factory();
    const server = await signedServer();
    const id = await f.add(A, 'mine', 'notes', server.url);
    const { url } = (await f.as(A, 'signIn', 'mine', id, 'http://127.0.0.1:1234/beluga/tool')) as { url: string };
    await f.as(A, 'signedIn', 'mine', id, { code: 'the-code', state: new URL(url).searchParams.get('state')! });
    await f.add(B, 'mine', 'other', 'https://x.example');
    const home = f.tools.homes.of(A);
    if (process.platform !== 'win32') expect([statSync(home.dir).mode & 0o777, statSync(home.secrets).mode & 0o777]).toEqual([0o700, 0o600]);
    expect(home.dir).not.toContain(A);
    expect(() => f.tools.homes.of('../../etc')).toThrow();
    await f.tools.memberRemoved(A);
    expect(existsSync(home.dir)).toBe(false);
    expect(server.state.revoked).toEqual(['refresh-1']);
    expect(((await f.as(B, 'list')) as FactoryTools).mine).toHaveLength(1);
  });
});

describe('the factory’s own agent setup in a member’s turn', () => {
  it('its servers, plugins and lent sign-ins reached a member’s run before, and stay out now', () => {
    const claude = path.join(root, '.claude');
    const plugin = path.join(root, 'plugins', 'slack');
    mkdirSync(path.join(claude, 'plugins'), { recursive: true });
    mkdirSync(plugin, { recursive: true });
    writeFileSync(path.join(root, '.claude.json'), JSON.stringify({ mcpServers: { figma: { type: 'http', url: 'https://figma.example' } } }));
    writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'slack@x': true } }));
    writeFileSync(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'slack@x': [{ scope: 'user', installPath: plugin }] } }));
    writeFileSync(path.join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { slack: { type: 'http', url: 'https://slack.example' } } }));
    // What every run there was given, a member's too.
    expect(Object.keys(ownerMcpServers(root, {}, root)).sort()).toEqual(['figma', 'plugin:slack:slack']);
    const here = { member: true, servers: { figma: { type: 'http' as const, url: 'http://127.0.0.1:1/t/x/figma' } }, refuses: () => undefined };
    // Their own figma is the one mounted; the plugin's is kept out by name.
    expect(factoryOwnDenied({ toolsHere: here }, root, {}, root)).toEqual({ deniedMcpServers: [{ serverName: 'plugin:slack:slack' }] });
    expect(factoryOwnDenied({ toolsHere: { ...here, member: false } }, root, {}, root)).toBeUndefined();
    expect(toolsHereConfig(here, ['figma', 'linear'])).toMatchObject({ 'mcp_servers.linear.enabled': false, 'mcp_servers.figma': { url: here.servers.figma.url } });

    const login = { claudeAiOauth: { accessToken: 'member' } };
    const main = { mcpOAuth: { 'slack|1': { accessToken: 'own-a', refreshToken: 'own-r', expiresAt: 10 } } };
    const lent = withMainMcp(login, main, 5);
    expect(JSON.stringify(lent)).toContain('own-a');
    const made = { 'linear|1': { accessToken: 'm-a', refreshToken: 'm-r' } };
    expect(withoutMainMcp({ ...lent, mcpOAuth: { ...(lent.mcpOAuth as object), ...made } }, main)).toMatchObject({ ...login, mcpOAuth: made });
    expect(JSON.stringify(withoutMainMcp(lent, main))).not.toContain('own-a');
  });
});

describe('what a computer offers a factory', () => {
  it('names and settings only: no value, and what holds a key or needs this computer stays', () => {
    const home = path.join(root, 'home');
    const entry = (name: string, config: object, from: 'user' | 'plugin' = 'user') => ({ name, config: config as never, from });
    const offers = toolOffers(
      [
        entry('plugin:linear:linear', { type: 'http', url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer v-secret-1' } }, 'plugin'),
        entry('search', { command: 'npx', args: ['-y', '@x/search-mcp@latest'], env: { SEARCH_KEY: 'v-secret-2' } }),
        entry('inUrl', { type: 'http', url: 'https://x.example/mcp?api_key=v-secret-3' }),
        entry('inPath', { type: 'http', url: 'https://x.example/s/a1b2c3d4e5f6a7b8c9d0e1f2a3b4/mcp' }),
        entry('inArg', { command: 'npx', args: ['tool', '--token', 'v-secret-4'] }),
        entry('filled', { command: 'npx', args: ['tool', '${SOME_VAR}'] }),
        entry('files', { command: 'node', args: [path.join(home, 'server.js')] }),
        entry('local', { type: 'http', url: 'http://localhost:3000/mcp' }),
        entry('old', { type: 'sse', url: 'https://x.example/sse' }),
      ],
      home,
    );
    expect(JSON.stringify(offers)).not.toContain('v-secret');
    expect(offers.filter((o) => o.add).map((o) => [o.name, o.add!.config])).toEqual([
      ['linear', { kind: 'web', url: 'https://mcp.linear.app/mcp', headers: ['Authorization'] }],
      ['search', { kind: 'program', command: 'npx', args: ['-y', '@x/search-mcp@latest'], env: ['SEARCH_KEY'] }],
    ]);
    expect(offers.filter((o) => o.stays).map((o) => o.name)).toEqual(['inUrl', 'inPath', 'inArg', 'filled', 'files', 'local', 'old']);
  });
});

it('OpenCode and the other agents get the run’s tools, never the factory’s own on a member’s turn, and no name passes for Beluga’s', () => {
  const here = { member: true, refuses: () => undefined, servers: { slack: { type: 'http' as const, url: 'http://127.0.0.1:1/t/x/slack' }, sentry: { type: 'stdio' as const, command: 'npx', args: ['sentry'], env: { KEY: 'v' } } } };
  expect(hereServers({ toolsHere: here }, { web: false, programs: true })).toMatchObject({ servers: [{ name: 'sentry', env: [{ name: 'KEY', value: 'v' }] }], without: ['slack'] });
  expect(hereServers({ toolsHere: here, lean: true } as never, { web: true, programs: true }).servers).toEqual([]);
  // OpenCode 1 and 2 say it each their own way; what couldn't be read is never taken for nothing.
  expect(openCodeOff({ mcp: { linear: { type: 'remote', url: 'https://x' } } }, here)).toEqual({ mcp: { linear: { type: 'remote', url: 'https://x', enabled: false } } });
  expect(openCodeOff(fromSources([{ info: { mcp: { servers: { linear: { type: 'remote', url: 'https://x' } } } } }]), here)).toEqual({ mcp: { servers: { linear: { type: 'remote', url: 'https://x', disabled: true } } } });
  expect(() => openCodeOff(undefined, here)).toThrow(/factory’s own tools/);
  expect(openCodeOff(undefined, { ...here, member: false })).toEqual({});
  expect([hereToolName('slack_post', 'mcp__opencode__slack_post', here), hereToolName('slack_x', 'Edit', here)]).toEqual(['mcp__slack__post', 'Edit']);
  expect(['slack', 'beluga_board', 'Beluga', 'claude-in-chrome'].map((n) => ToolName.safeParse(n).success)).toEqual([true, false, false, false]);
});
