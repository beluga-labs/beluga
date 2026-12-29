import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import nodeHttp from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexMcp } from '../src/agent/runtime/codex/mcp.js';
import { claudeServers } from '../src/capabilities/adapters/claude-servers.js';
import { codexServers } from '../src/capabilities/adapters/codex-servers.js';
import { patientFetch } from '../src/capabilities/adapters/careful-fetch.js';
import { mcpLinks } from '../src/capabilities/adapters/mcp-link.js';
import { type ConnectionTimes, ServerConnections } from '../src/capabilities/connections.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import type { ToolAnswer } from '../src/capabilities/ports/server-link.js';
import { FakeCodex } from './fake-codex.js';
import { waitFor } from './helpers.js';
import { type HttpFixture, httpFixture } from './mcp-http-fixture.js';

const tmp = (): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mcp-client-')));
const said = (a: ToolAnswer): string => String(a.content[0]?.text);

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

function connections(times: Partial<ConnectionTimes> = {}): ServerConnections {
  const c = new ServerConnections(mcpLinks({}), { times });
  closing.push(() => c.closeAll());
  return c;
}
async function web(): Promise<HttpFixture> {
  const f = await httpFixture();
  closing.push(f.close);
  return f;
}
const http = (url: string, extra: Partial<McpServer> = {}): McpServer => ({ runtime: 'claude', name: 'web', label: 'web', from: 'user', except: [], reach: { kind: 'http', url, headers: {} }, ...extra });

describe('connections to your MCP servers', () => {
  it('lists and calls tools over Streamable HTTP, and goes on after the server restarted', async () => {
    const f = await web();
    const c = connections();
    const server = http(f.url, { reach: { kind: 'http', url: f.url, headers: { Authorization: 'Bearer abc' } } });
    expect((await c.tools(server)).map((t) => t.name)).toEqual(['whoami', 'grow']);
    expect(said(await c.call(server, 'whoami', {}))).toBe('Bearer abc');
    f.restart();
    await expect(c.call(server, 'whoami', {})).rejects.toThrow();
    expect(said(await c.call(server, 'whoami', {}))).toBe('Bearer abc');
  });

  it('a server that hangs or is gone fails within its time, alone, and is tried again', async () => {
    let answers = false;
    const slow = await httpFixture(() => (answers ? false : new Promise(() => undefined)));
    closing.push(slow.close);
    const f = await web();
    const c = connections({ retryMs: 0 });
    const hung = http(slow.url, { startMs: 200 });
    const [bad, gone, good] = await Promise.allSettled([c.tools(hung), c.tools(http('http://127.0.0.1:1/mcp')), c.tools(http(f.url))]);
    expect([bad, gone]).toMatchObject([{ reason: { problem: 'timeout' } }, { reason: { problem: 'failed' } }]);
    expect(good.status).toBe('fulfilled');
    answers = true;
    expect(await c.tools(hung)).toHaveLength(2);
  });

  it('a change of the server’s tools reaches the list', async () => {
    const f = await web();
    const c = connections();
    for (const server of [http(f.url)]) {
      let changes = 0;
      const off = c.onChange(() => changes++);
      await c.tools(server);
      changes = 0;
      await c.call(server, 'grow', {});
      await waitFor(() => c.state(server).tools?.some((t) => t.name === 'late'));
      expect((await c.tools(server)).map((t) => t.name)).toContain('late');
      expect(changes).toBeGreaterThan(0);
      off();
    }
  });

  it('closes when idle and keeps what it knew', async () => {
    const f = await web();
    const c = connections({ idleMs: 20 });
    const server = http(f.url);
    await c.tools(server);
    await waitFor(() => c.state(server).status === 'idle' && f.sessions() === 0);
    expect(await c.tools(server)).toHaveLength(2);
    expect(f.sessions()).toBe(0);
  });

  it('a server still saying its tools ends when Beluga does, with no time left for anything else', async () => {
    let killed = 0;
    const c = new ServerConnections(async () => ({ tools: () => new Promise(() => undefined), call: () => Promise.reject(new Error()), close: async () => undefined, kill: () => void killed++ }));
    void c.tools(http('http://x')).catch(() => undefined);
    await waitFor(() => c.state(http('http://x')).status === 'starting');
    await new Promise((r) => setImmediate(r));
    process.emit('exit', 0);
    // At once: nothing that waits its turn runs after this.
    expect(killed).toBe(1);
  });

  it('a redirect to another address gets none of the server’s headers', async () => {
    const there = await web();
    const f = await httpFixture((_req, res) => (res.writeHead(307, { location: there.url }).end(), true));
    closing.push(f.close);
    const c = connections();
    const server = http(f.url, { reach: { kind: 'http', url: f.url, headers: { Authorization: 'Bearer abc', 'X-Api-Key': 'k-12345' } } });
    await c.tools(server);
    expect(there.seen.length).toBeGreaterThan(0);
    expect(there.seen.flatMap((h) => [h.authorization, h['x-api-key']]).filter(Boolean)).toEqual([]);
  });

  it('says that a key in its settings was refused, and shows no password in an error', async () => {
    const f = await httpFixture((_req, res) => (res.writeHead(401).end(), true));
    closing.push(f.close);
    const c = connections();
    const keyed = http(f.url, { reach: { kind: 'http', url: f.url, headers: { authorization: 'Bearer abc' } } });
    await expect(c.tools(keyed)).rejects.toMatchObject({ problem: 'failed', message: expect.stringContaining('refused the key') });
    const why = await c.tools(http('http://me:pass%40word@127.0.0.1:1/mcp')).then(() => '', (err: Error) => err.message);
    expect(why).not.toBe('');
    for (const secret of ['pass%40word', 'pass@word']) expect(why).not.toContain(secret);
  });

  it('never lists or calls a server that is off, or a tool you excluded', async () => {
    const f = await web();
    const c = connections();
    const off = http(f.url, { off: true });
    await expect(c.tools(off)).rejects.toMatchObject({ problem: 'off' });
    await expect(c.call(off, 'whoami', {})).rejects.toMatchObject({ problem: 'off' });
    expect(f.seen).toHaveLength(0);
    const part = http(f.url, { except: ['gr*'] });
    expect((await c.tools(part)).map((t) => t.name)).toEqual(['whoami']);
    await expect(c.call(part, 'grow', {})).rejects.toMatchObject({ problem: 'excluded' });
    const only = http(f.url, { only: ['grow'] });
    expect((await c.tools(only)).map((t) => t.name)).toEqual(['grow']);
    await expect(c.call(only, 'whoami', {})).rejects.toMatchObject({ problem: 'excluded' });
  });
});

describe('your servers as your agents have them', () => {
  it('Claude: a project’s server runs in its folder, also from a worktree, and its rules count', () => {
    const home = tmp();
    const repo = path.join(home, 'repo');
    const worktree = path.join(home, 'wt');
    mkdirSync(path.join(repo, '.git', 'worktrees', 'wt'), { recursive: true });
    mkdirSync(worktree);
    mkdirSync(path.join(home, '.claude'));
    writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'wt')}\n`);
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
      mcpServers: { figma: { type: 'http', url: 'https://f/mcp', oauth: { clientId: 'abc', callbackPort: 9 } }, blocked: { command: 'b' }, denied: { command: 'd' }, gone: { command: 'g' } },
      projects: { [repo]: { mcpServers: { db: { command: 'db', env: { KEY: '${DB_KEY}' } } }, disabledMcpServers: ['gone'] } },
    }));
    writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['mcp__figma__get_*', 'mcp__blocked', 'Bash(rm *)'] }, deniedMcpServers: [{ serverCommand: ['d'] }] }));
    const places = { vars: { DB_KEY: 'k' }, home, managed: path.join(home, 'none.json') };
    const by = Object.fromEntries(claudeServers(worktree, places).map((s) => [s.name, s]));
    expect(by.db).toMatchObject({ from: 'project', where: 'repo', project: repo, reach: { kind: 'stdio', cwd: repo, env: { KEY: 'k' } } });
    expect(by.figma).toMatchObject({ except: ['get_*'], reach: { oauth: { clientId: 'abc', callbackPort: 9 } } });
    expect([by.figma!.off, by.blocked!.off, by.denied!.off, by.gone]).toEqual([undefined, true, true, undefined]);
    expect(claudeServers(undefined, places).map((s) => s.name)).toEqual(['figma', 'blocked', 'denied', 'gone']);
  });

  it('Codex: the whole entry counts, with its variables, folder, tools and times', () => {
    const servers = codexServers([
      { name: 'local', config: { command: 'x', args: ['a'], env: { A: '1' }, env_vars: ['TOKEN', { name: 'FAR', source: 'remote' }, 'UNSET'], enabled: false, startup_timeout_sec: 12, tool_timeout_sec: 90 } },
      { name: 'web', config: { url: 'https://w/mcp', bearer_token_env_var: 'TOKEN', http_headers: { X: 'y' }, env_http_headers: { Z: 'FAR' }, enabled_tools: ['a', 'b'], disabled_tools: ['b'] } },
      { name: 'nokey', config: { url: 'https://n/mcp', bearer_token_env_var: 'UNSET' } },
    ], { TOKEN: 't', FAR: 'f' }, path.join(path.sep, 'home'));
    expect(servers[0]).toMatchObject({ off: true, startMs: 12_000, callMs: 90_000, reach: { env: { TOKEN: 't', A: '1' }, inherits: 'few' } });
    expect(servers[1]).toMatchObject({ from: 'user', only: ['a', 'b'], except: ['b'], reach: { kind: 'http', headers: { X: 'y', Z: 'f', Authorization: 'Bearer t' } } });
    expect(servers[2]!.reach).toMatchObject({ kind: 'unsupported', why: expect.stringContaining('UNSET') });
  });

  it('Codex gives its entries whole, from config/read alone', async () => {
    const codex = new FakeCodex();
    const entries = await new CodexMcp((dir) => codex.connect({ cwd: dir })).entries(tmp());
    expect(entries.map((e) => e.name)).toContain('github');
    expect(codex.sent('mcpServerStatus/list')).toEqual([]);
  });
});

describe('a request that hears nothing for long', () => {
  it('ends when Node’s own limit says so, and goes on without that limit', async () => {
    const server = nodeHttp.createServer((_req, res) => {
      res.writeHead(200).write('a');
      setTimeout(() => res.end('b'), 1_500);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    closing.push(() => server.close());
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(url).then((r) => r.body?.cancel());
    const read = (limit: number): Promise<string> => patientFetch({ headersTimeout: limit, bodyTimeout: limit })(url).then((r) => r.text());
    const [short, none] = await Promise.allSettled([read(100), read(0)]);
    expect([short.status, none]).toEqual(['rejected', { status: 'fulfilled', value: 'ab' }]);
  });
});
