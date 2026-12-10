import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer as SdkServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClaudeBackend } from '../src/agent/runtime/claude/runner.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { mcpLinks } from '../src/capabilities/adapters/mcp-link.js';
import { SIGN_IN_FILE, SignInFile } from '../src/capabilities/adapters/sign-in-file.js';
import { CapabilityCatalog } from '../src/capabilities/catalog.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import { Desk } from '../src/capabilities/desk.js';
import { NO_RULES } from '../src/capabilities/domain/owner-rules.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import { SignIns } from '../src/capabilities/sign-ins.js';
import { CALL_TOOL, FIND_TOOL, SEARCH_SUITE } from '../src/shared/capability-calls.js';
import { redactSecrets } from '../src/shared/steps.js';
import { observedBackend } from '../src/telemetry/observe.js';
import { type OAuthFixture, oauthFixture } from './mcp-oauth-fixture.js';
import { room } from './runtime-conformance.js';

/**
 * No token of Beluga's own sign-ins reaches an agent, a step, a trace or a log (BLG-31), whatever
 * the server says back. The whole path is real but the model: a sign-in, the search's call tool in
 * Claude's runner, and a server that repeats its tokens in all it answers.
 */

/** What the model does: a list of calls. `got`: what it reads back. */
const model = vi.hoisted(() => ({ calls: [] as Array<{ name: string; input: Record<string, unknown>; first?: () => void }>, got: [] as unknown[] }));
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Options }) => {
    async function* run() {
      yield { type: 'system', subtype: 'init', session_id: 's1' };
      const [here, there] = InMemoryTransport.createLinkedPair();
      await (options.mcpServers![SEARCH] as unknown as { instance: SdkServer }).instance.connect(there);
      const client = new Client({ name: 'model', version: '1' });
      await client.connect(here);
      for await (const _ of prompt) {
        for (const [i, { name, input, first }] of model.calls.entries()) {
          first?.();
          const id = `t${i}`;
          yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }] } };
          const result = await client.callTool({ name: name.slice(`mcp__${SEARCH}__`.length), arguments: input });
          model.got.push(result);
          yield { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: result.content, is_error: result.isError === true }] }, tool_use_result: result };
        }
        yield { type: 'result', subtype: 'success', is_error: false, result: 'done', modelUsage: {}, total_cost_usd: 0, session_id: 's1' };
      }
    }
    return Object.assign(run(), { interrupt: async () => undefined, setModel: async () => undefined, setPermissionMode: async () => undefined, mcpServerStatus: async () => [], close: () => undefined });
  },
}));
vi.mock('../src/agent/claude-code.js', async (original) => ({ ...(await original<object>()), claudeCodeReady: async () => undefined }));
const SEARCH = SEARCH_SUITE;

let web: OAuthFixture;
let file: string;
let logged: string[];
const closing: Array<() => unknown> = [];
beforeEach(async () => {
  let n = 0;
  // Words and digits: nothing in their shape says that they are secrets.
  web = await oauthFixture({ secret: (kind) => `${kind === 'access' ? 'sunflower' : kind === 'refresh' ? 'marmalade' : 'umbrella'}${4100 + ++n}`, repeats: true });
  file = path.join(mkdtempSync(path.join(os.tmpdir(), 'call-secrets-')), SIGN_IN_FILE);
  logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closing.splice(0)) await close();
  await web.close();
});

it('no token of a sign-in comes back from a call through the search: one that works, fails, is refused, or needs a new sign-in', async () => {
  const signIns = new SignIns(new SignInFile(file));
  const connections = new ServerConnections(mcpLinks({ vars: () => process.env, home: os.tmpdir(), fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) }), { times: { retryMs: 0 } });
  closing.push(() => signIns.close(), () => connections.closeAll());
  const server: McpServer = { runtime: 'claude', name: 'web', label: 'Web', from: 'user', except: [], reach: { kind: 'http', url: web.url, headers: {} } };
  const started = (await signIns.start(server)) as { url: string };
  const done = signIns.done(web.url);
  await fetch(started.url);
  expect(await done).toBe(true);
  expect(web.given.map(redactSecrets)).toEqual(web.given);

  const catalog = new CapabilityCatalog({ servers: async () => [server], skills: async () => [], accounts: () => signIns.accounts(web.url), rules: () => NO_RULES }, connections);
  const capabilities: AgentRunInput['capabilities'] = async (suites) =>
    new Desk({ catalog: await catalog.forRun({ requester: 'me', self: 'me', runtime: 'claude' }, suites), suites, told: new Set(), rank: async (_words, entries) => entries.map((e) => e.id) });

  const call = (tool: string, first?: () => void) => ({ name: CALL_TOOL, input: { tool: `mcp__web__${tool}`, arguments: {} }, ...(first ? { first } : {}) });
  model.got = [];
  model.calls = [
    { name: FIND_TOOL, input: { query: 'repeat' } },
    call('repeat'),
    call('fail'),
    call('refuse'),
    // The token ended: a new one takes its place within the call, and the server repeats the old ones too.
    call('repeat', () => web.endTokens()),
    // 401, and no new token.
    call('repeat', () => { web.refresh = 'refused'; web.endTokens(); }),
  ];
  const kept: unknown[] = [];
  const backend = observedBackend(createClaudeBackend({ cwd: process.cwd(), autoEdit: true, additionalDirectories: [], bridge: room }), 'claude', { level: () => 'on', turn: (t) => kept.push(['trace', t]) });
  const answer = await backend.run({
    prompt: 'go', ownWords: 'go', requesterName: 'me', viaAgent: false, context: [], scope: 'full', ownerMcp: true, signal: new AbortController().signal, capabilities,
    onEvent: (...e) => kept.push(['event', e]), onStep: (s) => kept.push(['step', s]), onFileTouched: () => undefined, canUseTool: async () => true,
  });
  await vi.waitFor(() => expect(kept.some((k) => (k as unknown[])[0] === 'trace')).toBe(true));

  // The calls went as they should, and what isn't a token is as the server said it.
  const texts = model.got.map((r) => JSON.stringify(r));
  expect(texts[1]).toContain('ann@example.com');
  expect(model.got.map((r) => Boolean((r as { isError?: boolean }).isError))).toEqual([false, false, true, true, false, true]);
  expect(texts[2]).toContain('could not do it');
  expect(texts[5]).toContain('sign in');
  expect(web.refreshes()).toBe(2);
  const tokens = web.given.filter((s) => /^(sunflower|marmalade)/.test(s));
  expect(tokens.length).toBe(4);

  const leaks = (where: string, text: string) => tokens.filter((secret) => text.includes(secret)).map((secret) => `${where}: ${secret}`);
  expect([
    ...texts.flatMap((t, i) => leaks(`the agent, call ${i}`, t)),
    ...kept.flatMap((k) => leaks(String((k as unknown[])[0]), JSON.stringify(k))),
    ...leaks('log', logged.join('\n')),
    ...leaks('answer', JSON.stringify(answer)),
    ...leaks('state', JSON.stringify([connections.state({ ...server, account: { id: signIns.accounts(web.url)[0]!.id, name: 'x' } }), signIns.lastError(web.url)])),
  ]).toEqual([]);
  expect(texts[1]).toContain('[redacted]');
});
