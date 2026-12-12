import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexMcp } from '../src/agent/runtime/codex/mcp.js';
import { McpConnect } from '../src/agent/runtime/claude/mcp-connect.js';
import { claudeConnectors, claudeServerNames, claudeServers } from '../src/capabilities/adapters/claude-servers.js';
import { codexServers } from '../src/capabilities/adapters/codex-servers.js';
import { connectorLinks } from '../src/capabilities/adapters/connector-link.js';
import { mcpLinks } from '../src/capabilities/adapters/mcp-link.js';
import { type ConnectionTimes, ServerConnections } from '../src/capabilities/connections.js';
import type { McpServer, Reach } from '../src/capabilities/domain/server.js';
import type { ToolAnswer } from '../src/capabilities/ports/server-link.js';
import { FakeCodex } from './fake-codex.js';
import { waitFor } from './helpers.js';
import { type HttpFixture, httpFixture } from './mcp-http-fixture.js';

const FIXTURE = path.resolve('tests/fixtures/mcp-server.mjs');
const tmp = (): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mcp-client-')));
const said = (a: ToolAnswer): string => String(a.content[0]?.text);

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

function connections(times: Partial<ConnectionTimes> = {}, vars: Record<string, string> = {}): ServerConnections {
  const c = new ServerConnections(mcpLinks({ vars: () => ({ ...process.env, ...vars }), home: os.tmpdir() }), { times });
  closing.push(() => c.closeAll());
  return c;
}
async function web(): Promise<HttpFixture> {
  const f = await httpFixture();
  closing.push(f.close);
  return f;
}
const stdio = (args: string[] = [], extra: Partial<McpServer> = {}, reach: Partial<Extract<Reach, { kind: 'stdio' }>> = {}): McpServer => ({
  runtime: 'claude', name: 'local', label: 'local', from: 'user', except: [],
  reach: { kind: 'stdio', command: process.execPath, args: [FIXTURE, ...args], env: {}, inherits: 'all', ...reach },
  ...extra,
});
const http = (url: string, extra: Partial<McpServer> = {}): McpServer => ({ runtime: 'claude', name: 'web', label: 'web', from: 'user', except: [], reach: { kind: 'http', url, headers: {} }, ...extra });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('connections to your MCP servers', () => {
  it('lists and calls tools over stdio, in the folder and with the variables it is set up with', async () => {
    const cwd = tmp();
    const c = connections({}, { OTHER: 'mine' });
    const all = stdio([], {}, { cwd, env: { API_KEY: 'set-here' } });
    expect((await c.tools(all)).map((t) => t.name)).toEqual(['echo', 'where', 'fail', 'stall', 'die', 'grow']);
    expect(c.state(all)).toMatchObject({ status: 'connected', instructions: 'Say echo first.' });
    expect(said(await c.call(all, 'echo', { say: 'hi' }))).toBe('hi');
    expect(JSON.parse(said(await c.call(all, 'where', {})))).toEqual({ cwd, key: 'set-here', other: 'mine' });
    // A tool's own failure and a refused argument are answers: the connection is fine.
    expect(await c.call(all, 'fail', {})).toMatchObject({ isError: true });
    expect(await c.call(all, 'echo', { say: 3 })).toMatchObject({ isError: true });
    expect(c.state(all).status).toBe('connected');
    // Codex gives a server only what its configuration names.
    expect(JSON.parse(said(await c.call(stdio([], {}, { cwd, inherits: 'few' }), 'where', {})))).toMatchObject({ other: null });
  });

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

  it('a server that hangs, crashes or is missing fails within its time, alone', async () => {
    const c = connections({ startMs: 20_000 });
    const good = stdio();
    const hung = stdio(['--hang'], { startMs: 300 });
    const crashed = stdio(['--crash'], {}, { env: { API_KEY: 'very-private-value' } });
    const missing = stdio([], {}, { command: path.join(tmp(), 'nothing-here') });
    const results = await Promise.allSettled([c.tools(hung), c.tools(crashed), c.tools(missing), c.tools(good)]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected', 'fulfilled']);
    const why = results.map((r) => (r.status === 'rejected' ? String(r.reason.message) : ''));
    expect(why[0]).toContain('didn’t start within');
    // What it said as it ended, without the key it said.
    expect(why[1]).toContain('Cannot start: bad key');
    expect(why[1]).not.toContain('very-private-value');
    expect(c.state(missing).status).toBe('failed');
  });

  it('a call that gets no answer, or ends the server, fails, and the next one reconnects', async () => {
    const c = connections();
    const server = stdio([], { callMs: 300 });
    await c.tools(server);
    await expect(c.call(server, 'stall', {})).rejects.toMatchObject({ problem: 'timeout' });
    const patient = stdio();
    expect(said(await c.call(patient, 'echo', { say: 'back' }))).toBe('back');
    await expect(c.call(patient, 'die', {})).rejects.toMatchObject({ problem: 'failed' });
    expect(said(await c.call(patient, 'echo', { say: 'again' }))).toBe('again');
  });

  it('a change of the server’s tools reaches the list, over both transports', async () => {
    const f = await web();
    const c = connections();
    for (const server of [stdio(), http(f.url)]) {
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

  it('leaves no process behind: the server’s, its child’s, or one still starting', async () => {
    const dir = tmp();
    const c = connections();
    const up = path.join(dir, 'up.json');
    const starting = path.join(dir, 'starting.json');
    await c.tools(stdio(['--child', up]));
    const late = c.tools(stdio(['--hang', '--child', starting])).catch((err: unknown) => err);
    const pids = await waitFor(() => [up, starting].every((f) => existsSync(f) && readFileSync(f, 'utf8').endsWith(']')) && [up, starting].flatMap((f) => JSON.parse(readFileSync(f, 'utf8')) as number[]), 20_000);
    expect(pids.every(alive)).toBe(true);
    c.closeAll();
    await waitFor(() => !pids.some(alive), 20_000);
    expect(await late).toMatchObject({ problem: 'off' });
    await expect(c.call(stdio(), 'echo', { say: 'x' })).rejects.toMatchObject({ problem: 'off' });
  });

  it.skipIf(process.platform === 'win32')('a server closed or stopped takes along what it started apart from itself, as a browser', async () => {
    for (const stop of ['reset', 'closeAll'] as const) {
      const c = connections();
      const file = path.join(tmp(), 'pids.json');
      const server = stdio(['--apart', '--child', file]);
      await c.tools(server);
      const pids = JSON.parse(readFileSync(file, 'utf8')) as number[];
      c[stop](server);
      await waitFor(() => !pids.some(alive), 20_000);
    }
  });

  it('a server still saying its tools ends when Beluga does, with no time left for anything else', async () => {
    let killed = 0;
    const c = new ServerConnections(async () => ({ tools: () => new Promise(() => undefined), call: () => Promise.reject(new Error()), close: async () => undefined, kill: () => void killed++ }));
    void c.tools(stdio()).catch(() => undefined);
    await waitFor(() => c.state(stdio()).status === 'starting');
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

  it('says that a key in its settings was refused, and shows no password or argument in an error', async () => {
    const f = await httpFixture((_req, res) => (res.writeHead(401).end(), true));
    closing.push(f.close);
    const c = connections();
    const keyed = http(f.url, { reach: { kind: 'http', url: f.url, headers: { authorization: 'Bearer abc' } } });
    await expect(c.tools(keyed)).rejects.toMatchObject({ problem: 'failed', message: expect.stringContaining('refused the key') });
    const said = stdio(['--crash', '--token', 'tok-value-1', '--key=key-value-2', 'postgres://me:pass%40word@host/db']);
    const why = await c.tools(said).then(() => '', (err: Error) => err.message);
    expect(why).toContain('Cannot start');
    for (const secret of ['tok-value-1', 'key-value-2', 'pass%40word', 'pass@word']) expect(why).not.toContain(secret);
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
      projects: { [repo]: { mcpServers: { db: { command: 'db', env: { KEY: '${DB_KEY}' } } }, disabledMcpServers: ['gone', 'claude.ai Gmail'] } },
    }));
    writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['mcp__figma__get_*', 'mcp__blocked', 'Bash(rm *)'] }, deniedMcpServers: [{ serverCommand: ['d'] }] }));
    const places = { vars: { DB_KEY: 'k' }, home, managed: path.join(home, 'none.json') };
    const by = Object.fromEntries(claudeServers(worktree, places).map((s) => [s.name, s]));
    expect(by.db).toMatchObject({ from: 'project', where: 'repo', project: repo, reach: { kind: 'stdio', cwd: repo, env: { KEY: 'k' } } });
    expect(by.figma).toMatchObject({ except: ['get_*'], reach: { oauth: { clientId: 'abc', callbackPort: 9 } } });
    expect([by.figma!.off, by.blocked!.off, by.denied!.off, by.gone!.off]).toEqual([undefined, true, true, true]);
    // Its name counts in each project, so nothing else takes it.
    expect(claudeServerNames(places)).toEqual(expect.arrayContaining(['figma', 'db', 'gone', 'claude.ai Gmail']));
    expect(claudeServers(undefined, places).map((s) => s.name)).toEqual(['figma', 'blocked', 'denied', 'gone']);
    expect(claudeConnectors(['claude.ai Gmail', 'claude.ai Docs'], worktree, places).map((s) => [s.label, s.off])).toEqual([['Gmail', true], ['Docs', undefined]]);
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

  it('a claude.ai connector goes through a Claude session with none of your other servers', async () => {
    const opened: string[][] = [];
    const connector: McpServerStatus = { name: 'claude.ai Docs', status: 'connected', scope: 'claudeai', tools: [{ name: 'guide', annotations: { readOnly: true } }] };
    let asked = 0;
    const claude = new McpConnect((_cwd, servers) => {
      opened.push(Object.keys(servers));
      return {
        // The connectors come after the session opened.
        mcpServerStatus: async () => (asked++ ? [connector] : []),
        request: async (req) => {
          if (req.tool === 'mcp__claude_ai_Docs__guide') return { response: { content: [{ type: 'text', text: 'ok' }] } };
          throw new Error('Tool failed');
        },
        close: () => undefined,
      };
    }, { home: tmp(), pollMs: 1, settleMs: 2_000 });
    closing.push(() => claude.close());
    const c = new ServerConnections(connectorLinks({ list: () => claude.connectors(), call: (s, t, a) => claude.connectorCall(s, t, a) }));
    closing.push(() => c.closeAll());
    const server: McpServer = { runtime: 'claude', name: 'claude.ai Docs', label: 'Docs', from: 'claude.ai', reach: { kind: 'connector' }, except: [] };
    expect(await c.tools(server)).toEqual([{ name: 'guide', annotations: { readOnlyHint: true } }]);
    expect(said(await c.call(server, 'guide', {}))).toBe('ok');
    expect(await c.call(server, 'other', {})).toMatchObject({ isError: true });
    expect(opened).toEqual([[]]);
  });
});
