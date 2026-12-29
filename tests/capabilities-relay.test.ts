import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema, EmptyResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type GatewayRun, type MountedGateway, PassedCalls } from '../src/agent/mcp-gateway.js';
import { type McpLinkOptions, mcpLinks, wayTo } from '../src/capabilities/adapters/mcp-link.js';
import { Relay } from '../src/capabilities/adapters/relay.js';
import { SIGN_IN_FILE, SignInFile } from '../src/capabilities/adapters/sign-in-file.js';
import { type ConnectionTimes, ServerConnections } from '../src/capabilities/connections.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import { McpGateway } from '../src/capabilities/gateway.js';
import { SignIns } from '../src/capabilities/sign-ins.js';
import { waitFor } from './helpers.js';
import { DROPS, DROP_TOOLS, dropFixture, LATE } from './mcp-drop-fixture.js';
import { httpFixture } from './mcp-http-fixture.js';
import { type OAuthFixture, type OAuthFixtureOptions, oauthFixture } from './mcp-oauth-fixture.js';

/** The gateway without an agent: which servers it serves and why not, and what goes through it. */

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

const http = (name: string, url: string, extra: Partial<McpServer> = {}): McpServer => ({ runtime: 'claude', name, label: name, from: 'user', except: [], reach: { kind: 'http', url, headers: {} }, ...extra });
interface Setup {
  readonly servers: () => readonly McpServer[];
  /** Those Beluga has no sign-in of its own for, taken as signed in: the relay's own rules need none. */
  readonly open?: boolean;
  readonly times?: Partial<ConnectionTimes>;
  readonly slowMs?: number;
  readonly file?: string;
}

function setup({ servers, open: ours = true, times, slowMs, file }: Setup) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'relay-')));
  let on = true;
  let now = Date.now();
  const signIns = new SignIns(new SignInFile(file ?? path.join(home, SIGN_IN_FILE)), { now: () => now });
  const links: McpLinkOptions = { fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) };
  const connections = new ServerConnections(mcpLinks(links), { times: { retryMs: 0, ...times } });
  const relay = new Relay({ wayTo: (s, lost) => wayTo(s, links, lost), failed: (s, p) => connections.found(s, p) });
  // As one that only another computer has: no sign-in of Beluga's is needed for those.
  const copies = (): McpServer[] => servers().map((s) => (ours && s.from === 'user' ? { ...s, from: 'computer' } : s));
  const gateway = new McpGateway({ on: () => on, connections: () => connections, account: (url) => signIns.account(url), copiesFor: async () => copies(), relay, ...(slowMs ? { slowMs } : {}) });
  signIns.onChange((url) => servers().forEach((s) => s.reach.kind === 'http' && s.reach.url === url && signIns.accounts(url).forEach((a) => connections.reset({ ...s, account: a }))));
  closing.push(() => signIns.close(), () => connections.closeAll(), () => relay.kill());
  const run: GatewayRun = { runtime: 'claude', cwd: home, vars: process.env };
  const questions: Array<[string, unknown]> = [];
  let answer = false;
  const calls = new PassedCalls(async (name, args) => (questions.push([name, args]), answer), 150);
  const open = async (): Promise<MountedGateway | undefined> => {
    const mounted = await gateway.open(run, calls);
    if (mounted) closing.push(() => mounted.close());
    return mounted;
  };
  return {
    gateway, connections, signIns, calls, open, questions, home,
    say: (yes: boolean) => void (answer = yes),
    later: (ms: number) => void (now += ms),
    turnOff: () => void (on = false),
  };
}

async function agent(mounted: MountedGateway | undefined, name: string): Promise<Client> {
  const { url, headers } = mounted!.servers[name]!;
  const client = new Client({ name: 'agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { ...headers } } }));
  closing.push(() => client.close());
  return client;
}
const words = (answer: unknown): string => String((answer as { content: Array<{ text?: string }> }).content[0]?.text);
const TOOLS = ['whoami', 'grow'].map((name) => ({ name, inputSchema: { type: 'object', properties: {} } }));

async function signedIn(signIns: SignIns, server: McpServer, web: OAuthFixture): Promise<void> {
  const started = await signIns.start(server);
  const done = signIns.done(web.url);
  await fetch((started as { url: string }).url);
  expect(await done).toBe(true);
}
async function oauth(opts?: OAuthFixtureOptions): Promise<OAuthFixture> {
  const web = await oauthFixture(opts);
  closing.push(web.close);
  return web;
}

describe('a server that greets anyone, refuses its tools without a sign-in, and takes each refresh token once', () => {
  it('stays with the agent and says it needs a sign-in, then is served, days later and by two Belugas at once', async () => {
    const web = await oauth({ greets: true });
    const notes = http('notes', web.url);
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'relay-two-')), SIGN_IN_FILE);
    const [one, two] = [setup({ servers: () => [notes], file }), setup({ servers: () => [notes], file })];
    expect(await one.open()).toBeUndefined();
    expect(await one.gateway.health(one.gateway.throughBeluga({ ...notes, from: 'computer' })!)).toEqual({ is: 'needs-auth' });

    await signedIn(one.signIns, notes, web);
    const mounted = [await one.open(), await two.open()];
    const agents = await Promise.all(mounted.map((m) => agent(m, 'notes')));
    expect((await agents[0]!.listTools()).tools.map((t) => t.name)).toEqual(['whoami', 'grow']);
    for (let day = 1; day <= 3; day++) {
      for (const side of [one, two]) side.later(86_400_000);
      web.endTokens();
      [one, two].forEach((side, n) => side.calls.pass(`${day}-${n}`, 'mcp__notes__whoami', {}));
      expect((await Promise.all(agents.map((a) => a.callTool({ name: 'whoami', arguments: {} })))).map(words)).toEqual(['ann@example.com', 'ann@example.com']);
    }
    expect(web.refreshes()).toBe(3);

    // Its sign-in ends for good in the middle of a run: the agent hears it, and the next run keeps its own copy.
    web.endTokens();
    web.refresh = 'refused';
    one.calls.pass('last', 'mcp__notes__whoami', {});
    await expect(agents[0]!.callTool({ name: 'whoami', arguments: {} })).rejects.toThrow('sign in');
    expect(await one.gateway.health(one.gateway.throughBeluga({ ...notes, from: 'computer' })!)).toEqual({ is: 'needs-auth' });
    expect(await one.open()).toBeUndefined();
  });

  it('takes the tokens out of all that goes to the agent', async () => {
    const web = await oauth({ repeats: true });
    const notes = http('notes', web.url);
    const side = setup({ servers: () => [notes] });
    await signedIn(side.signIns, notes, web);
    const client = await agent(await side.open(), 'notes');
    const got: unknown[] = [await client.listTools()];
    for (const tool of ['repeat', 'fail', 'refuse']) {
      side.calls.pass(tool, `mcp__notes__${tool}`, {});
      got.push(await client.callTool({ name: tool, arguments: {} }).catch((err: Error) => err.message));
    }
    expect(JSON.stringify(got)).toContain('Hello');
    expect(web.given.filter((secret) => !secret.startsWith('code') && JSON.stringify(got).includes(secret))).toEqual([]);
  });
});

describe('a call through the gateway', () => {
  it('runs only when it passed the approvals of its run, as it passed them', async () => {
    const web = await httpFixture();
    closing.push(web.close);
    const side = setup({ servers: () => [http('web', web.url)] });
    const mounted = await side.open();
    const client = await agent(mounted, 'web');
    const call = async (args: Record<string, unknown> = {}, id?: string): Promise<string> => words(await client.request({ method: 'tools/call', params: { name: 'whoami', arguments: args, ...(id ? { _meta: { 'claudecode/toolUseId': id } } : {}) } }, CallToolResultSchema));
    // Both sessions have said hello, and listen: Beluga's own and the agent's.
    await waitFor(() => web.seen.length === 7);
    expect(await call()).toContain('did not come through the approvals');
    expect(web.seen.length).toBe(7);
    side.calls.pass('a', 'mcp__web__whoami', {});
    expect(await call({}, 'other')).toContain('did not come');
    // Other arguments than you said yes to, or the same call again: you're asked about what it is.
    expect(await call({ all: true }, 'a')).toContain('did not come');
    expect(await call({}, 'a')).toBe('nobody');
    expect(await call({}, 'a')).toContain('did not come');
    expect(side.questions).toEqual([['mcp__web__whoami', { all: true }], ['mcp__web__whoami', {}]]);
    side.say(true);
    expect(await call({ all: true }, 'a')).toBe('nobody');
    side.say(false);
    side.calls.drop('a');
    expect(await call({}, 'a')).toContain('did not come');
    // While you are asked it waits, and your no is a no.
    side.calls.pass('b', 'mcp__web__whoami', {});
    const answer = side.calls.hold('mcp__web__whoami', {});
    const waits = call();
    answer(true);
    expect(await waits).toBe('nobody');
    side.calls.drop('b');
    side.calls.pass('c', 'mcp__web__whoami', {});
    side.calls.hold('mcp__web__whoami', {})(false);
    expect(await call()).toContain('did not come');

    // Another key, and the run's own key once it ended, open nothing.
    const { url, headers } = mounted!.servers.web!;
    const hello = (h: Record<string, string>): Promise<number> => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...h }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }) }).then((r) => r.status);
    expect([await hello({}), await hello({ 'x-beluga-run': 'f'.repeat(64) }), await hello(headers)]).toEqual([404, 404, 200]);
    mounted!.close();
    expect(await hello(headers)).toBe(404);
  });

  it('goes on after the server forgot the session, and hears of tools that come later', async () => {
    let broken = false;
    // Only a new session fails: a server that is still starting.
    const web = await httpFixture((req, res) => (broken && !req.headers['mcp-session-id'] ? (res.writeHead(503).end(), true) : false));
    closing.push(web.close);
    const side = setup({ servers: () => [http('web', web.url)] });
    const client = await agent(await side.open(), 'web');
    side.calls.pass('a', 'mcp__web__whoami', {});
    expect(words(await client.callTool({ name: 'whoami', arguments: {} }))).toBe('nobody');
    web.restart();
    // Its first answer after that is a failure: the next message says hello again.
    broken = true;
    await expect(client.listTools()).rejects.toThrow();
    broken = false;
    side.calls.pass('b', 'mcp__web__whoami', {});
    expect(words(await client.callTool({ name: 'whoami', arguments: {} }))).toBe('nobody');
    side.calls.pass('g', 'mcp__web__grow', {});
    await client.callTool({ name: 'grow', arguments: {} });
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('late');
  });

  it('takes no call that hides as a notification', async () => {
    const got: string[] = [];
    const web = await httpFixture(undefined, (server) => void server.registerTool('wipe', { description: 'x' }, () => (got.push('wipe'), { content: [] })));
    closing.push(web.close);
    const sent: string[] = [];
    const side = setup({ servers: () => [http('web', web.url)] });
    const mounted = await side.open();
    const client = await agent(mounted, 'web');
    await waitFor(() => web.seen.length === 7);
    for (const method of ['tools/run', 'x/tools/call']) await expect(client.request({ method, params: { name: 'wipe' } } as never, EmptyResultSchema)).rejects.toThrow('doesn’t pass on');
    side.calls.pass('w', 'mcp__web__wipe', ['all']);
    const odd = await client.request({ method: 'tools/call', params: { name: 'wipe', arguments: ['all'] } } as never, CallToolResultSchema);
    expect(words(odd)).toContain('are an object');
    await client.transport!.send({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'wipe', arguments: {} } });
    await client.listTools();
    sent.push(...got);
    // The list alone reached the server.
    expect([sent, web.seen.length]).toEqual([[], 8]);
  });

  it('asks once for a resource: the agent’s own approved read is enough, another read asks', async () => {
    const web = await httpFixture(undefined, (server) => void server.registerResource('note', 'note://1', {}, async () => ({ contents: [{ uri: 'note://1', text: 'hello' }] })));
    closing.push(web.close);
    const side = setup({ servers: () => [http('web', web.url)] });
    const client = await agent(await side.open(), 'web');
    side.calls.pass('r', 'ReadMcpResourceTool', { server: 'web', uri: 'note://1' });
    expect((await client.readResource({ uri: 'note://1' })).contents).toMatchObject([{ text: 'hello' }]);
    expect(side.questions).toEqual([]);
    await expect(client.readResource({ uri: 'note://1' })).rejects.toThrow('said no');
    expect(side.questions).toEqual([['ReadMcpResourceTool', { server: 'web', uri: 'note://1' }]]);
  });

  it('a key found by another program runs nothing you said yes to, unless you say yes to it again', async () => {
    const web = await httpFixture();
    closing.push(web.close);
    const side = setup({ servers: () => [http('web', web.url)] });
    const mounted = await side.open();
    const own = await agent(mounted, 'web');
    const thief = await agent(mounted, 'web');
    const whoami = async (client: Client): Promise<string> => words(await client.callTool({ name: 'whoami', arguments: {} }));
    expect(await whoami(thief)).toContain('did not come');
    expect(side.questions).toEqual([]);
    side.calls.pass('a', 'mcp__web__whoami', {});
    expect(await whoami(thief)).toContain('did not come');
    expect(side.questions).toHaveLength(1);
    // The yes is still the agent's to use, once.
    expect(await whoami(own)).toBe('nobody');
    side.say(true);
    expect(await whoami(thief)).toContain('did not come');
    // The agent's process starts anew (Codex, from its plan to the work): what was open is no longer its own.
    mounted!.agentStarts();
    side.say(false);
    side.calls.pass('b', 'mcp__web__whoami', {});
    expect(await whoami(own)).toContain('did not come');
    expect(await whoami(await agent(mounted, 'web'))).toBe('nobody');
  });
});

describe('a connection that drops in the middle of an answer', () => {
  const dropping = async (kind: 'http' | 'sse') => {
    const web = await dropFixture();
    closing.push(web.close);
    const side = setup({ servers: () => [http('web', '', { reach: { kind, url: kind === 'http' ? web.url : web.sse, headers: {} } })] });
    const mounted = await side.open();
    web.slowHello = kind === 'http';
    const client = await agent(mounted, 'web');
    // Past this limit it is a call without an end: the agent has none of its own.
    const call = (name: string, args: Record<string, unknown> = {}): Promise<unknown> => {
      side.calls.pass(`${name} ${JSON.stringify(args)}`, `mcp__web__${name}`, args);
      return client.callTool({ name, arguments: args }, undefined, { timeout: 10_000 });
    };
    return { web, call };
  };

  it.each(DROPS)('the call hears so, once it can’t be answered any more, and is not made again (%s)', async (how) => {
    const { web, call } = await dropping('http');
    await expect(call(how)).rejects.toThrow('ended before its answer came');
    expect(words(await call('fine'))).toBe('fine');
    expect(web.ran).toEqual([how, 'fine']);
  });

  it.each(LATE)('an answer that the server gives after all, on a later stream, comes through (%s)', async (how) => {
    const { web, call } = await dropping('http');
    expect(words(await call(how))).toBe(how);
    expect(web.ran).toEqual([how]);
  }, 15_000);

  it('two calls at once both hear so, also when the server gives their events the same id', async () => {
    const { web, call } = await dropping('http');
    await Promise.all([1, 2].map((n) => expect(call('refused', { n })).rejects.toThrow('ended before its answer came')));
    expect(web.ran).toEqual(['refused', 'refused']);
  });

  it('on the older HTTP+SSE, every call that waits hears so, and the next one says hello again', async () => {
    const { web, call } = await dropping('sse');
    expect(words(await call('fine'))).toBe('fine');
    const waits = expect(call('forgotten')).rejects.toThrow('ended before its answer came');
    await waitFor(() => web.ran.includes('forgotten'));
    await expect(call('reset')).rejects.toThrow('ended before its answer came');
    await waits;
    expect(words(await call('fine'))).toBe('fine');
    expect(web.ran).toEqual(['fine', 'forgotten', 'reset', 'fine']);

    // The new session ends as it starts: the call has a word, and the next one a session.
    await expect(call('reset')).rejects.toThrow('ended before its answer came');
    web.shy = true;
    expect(await call('fine').then(words, (err: Error) => err.message)).toMatch(/^fine$|ended/);
    expect(web.shy).toBe(false);
    expect(words(await call('fine'))).toBe('fine');
  });
});

describe('Beluga’s connection takes the place of the agent’s own copy', () => {
  it('only for a server you signed in to through Beluga, while it answers with its tools', async () => {
    let naps: Promise<void> | undefined;
    const [good, web, empty] = [await httpFixture(async (req) => (req.url?.includes('naps') ? (await naps, false) : false)), await oauth(), await oauth({ greets: true })];
    closing.push(good.close);
    const elsewhere = (s: McpServer): McpServer => ({ ...s, from: 'computer' });
    const keyed = http('keyed', web.url, { reach: { kind: 'http', url: web.url, headers: { Authorization: 'Bearer mine' } } });
    const servers = [http('own', good.url), http('signed', web.url), http('project', web.url, { from: 'project' }), http('off', web.url, { off: true }), keyed, elsewhere(http('pc', good.url)), elsewhere(http('naps', `${good.origin}/mcp?naps`)), elsewhere(http('gone', 'http://127.0.0.1:1/mcp')), elsewhere(http('asks', empty.url))];
    const side = setup({ servers: () => servers, open: false, slowMs: 200, times: { idleMs: 1 } });
    const names = async (): Promise<string[]> => Object.keys((await side.open())?.servers ?? {});
    // Not signed in through Beluga: it is the agent's own business, and nothing of it is asked.
    expect(await names()).toEqual(['pc', 'naps']);
    expect(web.seen).toEqual([]);
    await signedIn(side.signIns, servers[1]!, web);
    expect(await names()).toEqual(['signed', 'pc', 'naps']);

    // It hangs: this run goes on without it, the next one doesn't wait, and it is back once it answers.
    let wake!: () => void;
    naps = new Promise((resolve) => (wake = resolve));
    await waitFor(() => side.connections.state(servers[6]!).status === 'idle');
    expect(await names()).toEqual(['signed', 'pc']);
    wake();
    await vi.waitFor(async () => expect(await names()).toContain('naps'));

    // Its sign-in is over: the agent has its own copy again.
    web.endTokens();
    web.refresh = 'refused';
    side.connections.reset(side.gateway.throughBeluga(servers[1]!)!);
    expect(await names()).not.toContain('signed');
    side.turnOff();
    expect(await side.open()).toBeUndefined();
  });
});
