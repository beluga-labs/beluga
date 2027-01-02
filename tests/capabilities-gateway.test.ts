import { mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenGateway } from '../src/agent/mcp-gateway.js';
import { findCodex } from '../src/agent/runtime/codex/app-server.js';
import { createClaudeBackend } from '../src/agent/runtime/claude/runner.js';
import { createCodexBackend } from '../src/agent/runtime/codex/runner.js';
import { ToolHost } from '../src/agent/tool-host.js';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { claudeServers } from '../src/capabilities/adapters/claude-servers.js';
import { codexServers } from '../src/capabilities/adapters/codex-servers.js';
import { type McpLinkOptions, mcpLinks, wayTo } from '../src/capabilities/adapters/mcp-link.js';
import { Relay } from '../src/capabilities/adapters/relay.js';
import { SIGN_IN_FILE, SignInFile } from '../src/capabilities/adapters/sign-in-file.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import { McpGateway } from '../src/capabilities/gateway.js';
import { SignIns } from '../src/capabilities/sign-ins.js';
import { claudeModel, codexModel, type FakeModel, type ScriptedCall } from './fake-models.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import { type HttpFixture, httpFixture } from './mcp-http-fixture.js';
import { type OAuthFixture, oauthFixture } from './mcp-oauth-fixture.js';
import { waitFor } from './helpers.js';
import { room } from './runtime-conformance.js';

/**
 * The real Claude Code and the real Codex, each with a model that makes set calls: a server you signed
 * in to through Beluga works, although the agent itself isn't signed in to it, and so does one that only
 * another computer of yours has. The agent's other servers stay its own.
 */

const closing: Array<() => unknown> = [];
let home: string;
let notes: OAuthFixture;
let plain: HttpFixture;

beforeEach(async () => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gateway-')));
  for (const dir of ['claude', 'codex', 'w', 'beluga']) mkdirSync(path.join(home, dir));
  [notes, plain] = await Promise.all([oauthFixture(), httpFixture()]);
  closing.push(notes.close, plain.close);
  // None of your own settings, sign-ins or keys: this computer's Claude Code and Codex start on empty homes.
  vi.stubEnv('HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'claude'));
  vi.stubEnv('CODEX_HOME', path.join(home, 'codex'));
  vi.stubEnv('BELUGA_HOME', path.join(home, 'beluga'));
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-fake');
  vi.stubEnv('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1');
  vi.stubEnv('ENABLE_TOOL_SEARCH', 'false');
});
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

const web = (runtime: McpServer['runtime'], name: string, url: string, from: McpServer['from'] = 'user'): McpServer => ({ runtime, name, label: name, from, except: [], reach: { kind: 'http', url, headers: {} } });

/** The gateway as the daemon makes it, signed in to `notes`, and with a server of another computer. */
async function gatewayFor(runtime: McpServer['runtime']): Promise<OpenGateway> {
  const signIns = new SignIns(new SignInFile(path.join(home, 'beluga', SIGN_IN_FILE)));
  const links: McpLinkOptions = { fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) };
  const connections = new ServerConnections(mcpLinks(links));
  const relay = new Relay({ wayTo: (s, lost) => wayTo(s, links, lost) });
  const gateway = new McpGateway({
    on: () => true,
    connections: () => connections,
    account: (url) => signIns.account(url),
    copiesFor: async (run) => [...(run.runtime === 'claude' ? claudeServers(run.cwd, { vars: run.vars, home, managed: path.join(home, 'none') }) : codexServers(run.entries ?? [], run.vars, home)), web(runtime, 'elsewhere', plain.url, 'computer')],
    relay,
  });
  closing.push(() => signIns.close(), () => connections.closeAll(), () => relay.kill());
  const started = await signIns.start(web(runtime, 'notes', notes.url));
  await fetch((started as { url: string }).url);
  expect(await signIns.done(notes.url) ?? true).toBe(true);
  return gateway.open;
}

const CALLS: ScriptedCall[] = ['notes', 'elsewhere', 'own'].map((server) => ({ server, tool: 'whoami', args: {} }));

async function turn(backend: AgentBackend, model: FakeModel, open: OpenGateway | undefined, more: Partial<AgentRunInput> = {}): Promise<{ readonly asked: string[]; readonly answers: string }> {
  const asked: string[] = [];
  const input: AgentRunInput = {
    prompt: 'go', requesterName: 'kay', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal,
    onEvent: () => undefined, onFileTouched: () => undefined, ownerMcp: true,
    canUseTool: async (name) => (asked.push(name), true),
    place: { cwd: path.join(home, 'w'), additionalDirectories: [], autoEdit: true, onSession: () => undefined },
    ...(open ? { mcpGateway: open } : {}),
    ...more,
  };
  // Compacting has no answer.
  expect(await backend.run(input)).toContain(input.prompt === '/compact' ? '' : 'done');
  const last = model.requests.at(-1)!;
  return { asked, answers: JSON.stringify(last.messages ?? last.input) };
}

/** Each call asked about once, answered as who Beluga signed in as, and no token in what the model got. */
function check({ asked, answers }: { readonly asked: string[]; readonly answers: string }): void {
  expect(asked).toEqual(['mcp__notes__whoami', 'mcp__elsewhere__whoami', 'mcp__own__whoami']);
  expect(answers).toContain('ann@example.com');
  expect(answers.match(/nobody/g)).toHaveLength(2);
  expect(notes.given.filter((secret) => answers.includes(secret))).toEqual([]);
}

describe('a server through Beluga, in the real agents', () => {
  it('Claude Code', { timeout: 60_000 }, async () => {
    writeFileSync(path.join(home, 'claude', '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { notes: { type: 'http', url: notes.url }, own: { type: 'http', url: plain.url } } }));
    const model = await claudeModel(CALLS);
    closing.push(model.close);
    vi.stubEnv('ANTHROPIC_BASE_URL', model.url);
    check(await turn(createClaudeBackend({ cwd: home, autoEdit: false, additionalDirectories: [], bridge: room }), model, await gatewayFor('claude')));
  });

  // Claude Code seals its cache with a key it keeps in the computer's secret store: a pretend one here, as an empty home on macOS has none.
  it.skipIf(process.platform === 'win32')('Claude Code keeps the tools of your own server for the next turn, and never those of a server through Beluga', { timeout: 90_000 }, async () => {
    if (process.platform === 'darwin') vi.stubEnv('PATH', `${path.resolve('tests/fixtures/pretend-keychain')}:${process.env.PATH}`);
    const own = await httpFixture(undefined, undefined, 'Ask whoami first.');
    closing.push(own.close);
    writeFileSync(path.join(home, 'claude', '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { notes: { type: 'http', url: notes.url }, own: { type: 'http', url: own.url } } }));
    const backend = createClaudeBackend({ cwd: home, autoEdit: false, additionalDirectories: [], bridge: room });
    const open = await gatewayFor('claude');
    let session: string | undefined;
    /** A turn whose first request offers every server's tools. → how many requests your own server got in it. */
    const offered = async (prompt = 'go'): Promise<number> => {
      const model = await claudeModel([]);
      closing.push(model.close);
      vi.stubEnv('ANTHROPIC_BASE_URL', model.url);
      const before = own.seen.length;
      await turn(backend, model, open, { prompt, place: { cwd: path.join(home, 'w'), additionalDirectories: [], autoEdit: true, ...(session ? { resume: session } : {}), onSession: (id) => void (session = id) } });
      const tools = (model.requests[0]!.tools as Array<{ name: string }>).map((t) => t.name).filter((n) => n.endsWith('__whoami')).sort();
      expect(tools).toEqual(['mcp__elsewhere__whoami', 'mcp__notes__whoami', 'mcp__own__whoami']);
      return own.seen.length - before;
    };
    const kept = (): string[] => readdirSync(path.join(home, 'claude', 'mcp-discovery-cache')).filter((f) => f.endsWith('.json'));
    const past = (): Promise<unknown> => waitFor(() => Date.now() - statSync(path.join(home, 'claude', 'mcp-discovery-cache', kept()[0]!)).mtimeMs > 1_100);
    expect(await offered()).toBeGreaterThan(0);
    // Not only the first one: a cached turn leaves the chat as it was.
    expect(await offered()).toBe(0);
    expect(await offered()).toBe(0);
    expect(kept()).toHaveLength(1);
    // A server says how to use it when Claude Code connects, once for a chat: a new chat connects, and so does one whose history was compacted.
    session = undefined;
    await past();
    expect(await offered()).toBeGreaterThan(0);
    await offered('/compact');
    await past();
    expect(await offered()).toBeGreaterThan(0);
    expect(await offered()).toBe(0);
    vi.stubEnv('MCP_DISCOVERY_CACHE', '0');
    expect(await offered()).toBeGreaterThan(0);
  });

  it.skipIf(!findCodex())('Codex', { timeout: 60_000 }, async () => {
    const model = await codexModel(CALLS);
    closing.push(model.close);
    writeFileSync(path.join(home, 'codex', 'config.toml'), `model = "gpt-5"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${model.url}/v1"\nwire_api = "responses"\nsupports_websockets = false\n[mcp_servers.notes]\nurl = "${notes.url}"\n[mcp_servers.own]\nurl = "${plain.url}"\n`);
    const host = new ToolHost({ command: process.execPath, args: [path.resolve('node_modules/tsx/dist/cli.mjs'), path.resolve('src/cli.ts')] });
    closing.push(() => host.close());
    check(await turn(createCodexBackend({ cwd: home, autoEdit: true, additionalDirectories: [], bridge: room, toolHost: host }), model, await gatewayFor('codex'), { model: 'gpt-5' }));
  });
});
