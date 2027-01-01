import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXTERNAL_ACCESS } from '../src/external/coverage.js';
import { mcpLinks } from '../src/capabilities/adapters/mcp-link.js';
import { SIGN_IN_FILE, SignInFile } from '../src/capabilities/adapters/sign-in-file.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import { McpGateway } from '../src/capabilities/gateway.js';
import { type McpBackend, OwnConnections } from '../src/capabilities/own-connections.js';
import { SignIns } from '../src/capabilities/sign-ins.js';
import type { McpServerRow } from '../src/shared/mcp.js';
import { type HttpFixture, httpFixture } from './mcp-http-fixture.js';
import { type OAuthFixture, oauthFixture } from './mcp-oauth-fixture.js';

/** An agent's list of MCP servers with Beluga's part in it, and one sign-in for all agents. */

let web: OAuthFixture;
let open: HttpFixture;
let file: string;
let on: boolean;
let toggled: () => void;
const made: OwnConnections[] = [];

beforeEach(async () => {
  [web, open] = await Promise.all([oauthFixture(), httpFixture()]);
  file = path.join(mkdtempSync(path.join(os.tmpdir(), 'own-')), SIGN_IN_FILE);
  on = true;
});
afterEach(async () => {
  for (const m of made.splice(0)) m.close();
  await Promise.all([web.close(), open.close()]);
});

const at = (name: string, url: string, extra: Partial<McpServer> = {}): McpServer => ({ runtime: 'claude', name, label: name, from: 'user', except: [], reach: { kind: 'http', url, headers: {} }, ...extra });
const row = (name: string, status: McpServerRow['status'], extra: Partial<McpServerRow> = {}): McpServerRow => ({ name, label: name, from: 'user', status, canSignIn: status === 'needs-auth', ...extra });

/** Claude and Codex, each with its own words for how a server is, and the sign-ins that were left to them. */
function agents(servers: readonly McpServer[], says: Readonly<Record<'claude' | 'codex', readonly McpServerRow[]>>) {
  const signIns = new SignIns(new SignInFile(file));
  const links = mcpLinks({ fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) });
  const gateway: McpGateway = new McpGateway({ on: () => on, connections: () => own.connections, account: (url) => signIns.account(url), copiesFor: async () => servers, relay: { mount: () => Promise.reject(new Error('no run here')) } });
  const own: OwnConnections = new OwnConnections({ on: () => on, watch: (listener) => ((toggled = listener), () => undefined), folders: () => [], signIns, servers: async () => servers, open: links, gateway: () => gateway });
  made.push(own);
  const left: string[] = [];
  const agent: McpBackend = {
    mcpServers: async (_projects, runtime) => says[runtime as 'claude' | 'codex'],
    mcpSignIn: async (_projects, name) => (left.push(name), { url: `https://agent.example/${name}` }),
    mcpSignedIn: async () => true,
    mcpSigningIn: () => false,
  };
  const mcp = own.over(agent);
  return { own, mcp, agent, left, list: (runtime: 'claude' | 'codex' = 'claude') => mcp.mcpServers!([], runtime) };
}

describe('your MCP servers with Beluga’s part in them', () => {
  it('signed in once in one agent, it works in the other too; signed out, it is out of both', async () => {
    const servers = [at('notes', web.url), at('remarks', web.url, { runtime: 'codex' })];
    const a = agents(servers, { claude: [row('notes', 'needs-auth')], codex: [row('remarks', 'needs-auth')] });
    expect(await a.list('codex')).toEqual([row('remarks', 'needs-auth')]);
    const started = await a.mcp.mcpSignIn!([], 'notes', 'claude');
    const waits = a.mcp.mcpSignedIn!('notes', 'claude');
    expect(a.mcp.mcpSigningIn!('notes', 'claude')).toBe(true);
    await fetch((started as { url: string }).url);
    expect(await waits).toBe(true);
    // Whoever asks once it is over still hears how it went.
    expect(await a.mcp.mcpSignedIn!('notes', 'claude')).toBe(true);
    const [claude, codex] = [await a.list('claude'), await a.list('codex')];
    for (const rows of [claude, codex]) expect(rows).toMatchObject([{ status: 'connected', canSignIn: false, tools: 2, beluga: { account: { name: 'ann@example.com' } } }]);
    expect([...web.given, web.url].filter((secret) => JSON.stringify([claude, codex, started]).replace(JSON.stringify(started), '').includes(secret))).toEqual([]);
    expect(a.left).toEqual([]);
    expect(a.own.signOut(claude[0]!.beluga!.account!.id)).toBe(true);
    expect([await a.list('claude'), await a.list('codex')]).toEqual([[row('notes', 'needs-auth')], [row('remarks', 'needs-auth')]]);
  });

  it('leaves what works by itself alone, and offers Beluga’s sign-in only where it could be used', async () => {
    const servers = [at('works', open.url), at('keyed', open.url, { reach: { kind: 'http', url: open.url, headers: { Authorization: 'Bearer x' } } }), at('project', open.url, { from: 'project' }), at('program', '', { reach: { kind: 'stdio', command: 'x', args: [], env: {}, inherits: 'all' } })];
    const own = servers.map((s) => row(s.name, 'connected'));
    const a = agents(servers, { claude: own, codex: [] });
    expect(await a.list()).toEqual([{ ...own[0], canShare: true }, ...own.slice(1)]);
    expect(open.seen).toEqual([]);
    // It asks for no sign-in, so there is nothing to share: said, and the agent's own way is tried.
    expect(await a.mcp.mcpSignIn!([], 'project', 'claude')).toEqual({ url: 'https://agent.example/project' });
  });

  it('where a service doesn’t let Beluga in, the agent signs in by itself', async () => {
    web.registers = false;
    const a = agents([at('notes', web.url)], { claude: [row('notes', 'needs-auth')], codex: [] });
    expect(await a.mcp.mcpSignIn!([], 'notes', 'claude')).toEqual({ url: 'https://agent.example/notes' });
    expect(await a.mcp.mcpSignedIn!('notes', 'claude')).toBe(true);
    expect(a.left).toEqual(['notes']);
  });

  it('signs in again to one server: the old account stays until the new one is there, the others stay, and no agent takes over', async () => {
    const other = await oauthFixture();
    try {
      const a = agents([at('notes', web.url), at('mail', other.url)], { claude: [row('notes', 'needs-auth'), row('mail', 'needs-auth')], codex: [] });
      for (const name of ['notes', 'mail']) {
        await fetch(((await a.mcp.mcpSignIn!([], name, 'claude')) as { url: string }).url);
        await a.mcp.mcpSignedIn!(name, 'claude');
      }
      const accounts = async () => (await a.list()).map((r) => [r.status, r.canSignInAgain, r.beluga?.account?.name]);
      const ann = ['connected', true, 'ann@example.com'];
      expect(await accounts()).toEqual([ann, ann]);
      web.user = 'bob@example.com';
      const page = (await a.mcp.mcpSignIn!([], 'notes', 'claude', true)) as { url: string };
      expect(await accounts()).toEqual([ann, ann]);
      await fetch(page.url);
      expect(await a.mcp.mcpSignedIn!('notes', 'claude')).toBe(true);
      expect(await accounts()).toEqual([['connected', true, 'bob@example.com'], ann]);
      const { account } = (await a.list())[0]!.beluga!;
      expect(await a.own.connections!.call({ ...at('notes', web.url), account: account! }, 'whoami', {})).toMatchObject({ content: [{ text: 'bob@example.com' }] });
      web.registers = false;
      expect(await a.mcp.mcpSignIn!([], 'notes', 'claude', true)).toHaveProperty('error');
      expect([a.left, await accounts()]).toEqual([[], [['connected', true, 'bob@example.com'], ann]]);
    } finally {
      await other.close();
    }
  });

  it('signs in again where the agent keeps the sign-in, and starts nothing for a server that has none', async () => {
    const a = agents([at('notes', web.url), at('works', open.url)], { claude: [row('notes', 'connected'), row('works', 'connected')], codex: [] });
    expect(await a.mcp.mcpSignIn!([], 'notes', 'claude', true)).toEqual({ url: 'https://agent.example/notes' });
    expect(await a.mcp.mcpSignIn!([], 'works', 'claude', true)).toEqual({ error: expect.stringContaining('works without a sign-in') });
    expect(a.left).toEqual(['notes']);
  });

  it('turned off after a sign-in: signing in again waits for the agent’s own, and still says when there is none to make', async () => {
    const a = agents([at('notes', web.url), at('works', open.url)], { claude: [row('notes', 'connected'), row('works', 'connected')], codex: [] });
    await fetch(((await a.mcp.mcpSignIn!([], 'notes', 'claude')) as { url: string }).url);
    expect(await a.mcp.mcpSignedIn!('notes', 'claude')).toBe(true);
    on = false;
    toggled();
    a.agent.mcpSignedIn = async () => false;
    expect(await a.mcp.mcpSignIn!([], 'notes', 'claude', true)).toEqual({ url: 'https://agent.example/notes' });
    expect(await a.mcp.mcpSignedIn!('notes', 'claude')).toBe(false);
    expect(await a.mcp.mcpSignIn!([], 'works', 'claude', true)).toEqual({ error: expect.stringContaining('works without a sign-in') });
  });

  it('while Beluga can’t reach it, the row says that the agent goes on with its own copy', async () => {
    const a = agents([at('notes', web.url)], { claude: [row('notes', 'connected', { tools: 5 })], codex: [] });
    await fetch(((await a.mcp.mcpSignIn!([], 'notes', 'claude')) as { url: string }).url);
    expect(await a.mcp.mcpSignedIn!('notes', 'claude')).toBe(true);
    expect((await a.list())[0]).toMatchObject({ tools: 2 });
    web.hold = { path: '/mcp', until: Promise.reject(new Error('down')) };
    web.hold.until.catch(() => undefined);
    a.own.connections!.reset({ ...at('notes', web.url), account: (await a.list())[0]!.beluga!.account! });
    expect((await a.list())[0]).toMatchObject({ status: 'connected', tools: 5, beluga: { resting: true } });
  });

  it('brings a server of another computer of yours, for the agent that has it there', async () => {
    const a = agents([at('sentry', open.url, { from: 'computer', where: 'PC' })], { claude: [], codex: [] });
    expect(await a.list('claude')).toMatchObject([{ name: 'sentry', from: 'computer', where: 'PC', status: 'connected', tools: 2 }]);
    expect(await a.list('codex')).toEqual([]);
  });

  it('turned off, also while a sign-in registers: no page opens, nothing is kept, and each agent is as it was', async () => {
    const a = agents([at('notes', web.url)], { claude: [row('notes', 'needs-auth')], codex: [] });
    let go!: () => void;
    web.hold = { path: '/register', until: new Promise<void>((resolve) => (go = resolve)) };
    const started = a.mcp.mcpSignIn!([], 'notes', 'claude');
    await new Promise((r) => setImmediate(r));
    on = false;
    toggled();
    go();
    expect(await started).toEqual({ url: 'https://agent.example/notes' });
    expect([web.exchanges(), existsSync(file), a.own.connections]).toEqual([0, false, undefined]);
    expect(await a.list()).toEqual([row('notes', 'needs-auth')]);
  });

  it('no agent outside Beluga signs you out', () => {
    expect(EXTERNAL_ACCESS['capabilities.signOut']).toHaveProperty('refused');
  });
});
