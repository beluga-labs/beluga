import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClaudeBackend } from '../src/agent/runtime/claude/runner.js';
import { withHiddenSkills } from '../src/agent/runtime/claude/native-copies.js';
import { toStandIn } from '../src/agent/runtime/claude/model-stand-in.js';
import { createCodexBackend } from '../src/agent/runtime/codex/runner.js';
import { hiddenServerArgs } from '../src/agent/runtime/copilot/run-parts.js';
import { hiddenCopies, runConfig } from '../src/agent/runtime/opencode/config.js';
import type { AgentRunInput, StandsIn } from '../src/agent/types.js';
import { ownerSources } from '../src/capabilities/adapters/owner-sources.js';
import { SwitchFile } from '../src/capabilities/adapters/switch-file.js';
import { CapabilityCatalog } from '../src/capabilities/catalog.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import type { SkillSetup } from '../src/capabilities/domain/setup.js';
import { ServerError } from '../src/capabilities/ports/server-link.js';
import { AgentSearch, type SearchingRun } from '../src/capabilities/searching.js';
import { CapabilitySwitch } from '../src/capabilities/switch.js';
import { CALL_TOOL } from '../src/shared/capability-calls.js';
import { FakeCodex } from './fake-codex.js';
import { room } from './runtime-conformance.js';

/** What each agent starts with, with the switch on and off (BLG-16). */

const sdk = vi.hoisted(() => ({ options: [] as Options[], prompts: [] as unknown[], skills: undefined as string[] | undefined }));
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<{ message: { content: unknown } }>; options: Options }) => {
    sdk.options.push(options);
    async function* run() {
      yield { type: 'system', subtype: 'init', session_id: 's1', ...(sdk.skills ? { skills: sdk.skills } : {}) };
      for await (const msg of prompt) {
        sdk.prompts.push(msg.message.content);
        yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', modelUsage: {}, total_cost_usd: 0, session_id: 's1' };
      }
    }
    return Object.assign(run(), { interrupt: async () => undefined, setModel: async () => undefined, setPermissionMode: async () => undefined, mcpServerStatus: async () => [], close: () => undefined });
  },
}));
vi.mock('../src/agent/claude-code.js', async (original) => ({ ...(await original<object>()), claudeCodeReady: async () => undefined }));
const mine = vi.hoisted(() => ({ servers: { linear: { type: 'http' as const, url: 'https://linear/mcp' }, locked: { type: 'http' as const, url: 'https://locked/mcp' } } }));
vi.mock('../src/agent/runtime/claude/owner-mcp.js', async (original) => ({ ...(await original<object>()), ownerMcpServers: () => mine.servers }));

const closing: Array<() => unknown> = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
  sdk.skills = undefined;
  vi.unstubAllEnvs();
});

const at = (name: string, extra: Partial<McpServer> = {}): McpServer => ({ runtime: 'claude', name, label: name, from: 'user', except: [], reach: { kind: 'http', url: `https://${name}/mcp`, headers: {} }, ...extra });
const skill = (name: string, extra: Partial<SkillSetup> = {}): SkillSetup => ({ runtime: 'claude', name, from: 'user', chars: 1, file: `/s/${name}/SKILL.md`, ...extra });
const SERVERS = [at('linear'), at('linear', { runtime: 'codex' }), at('locked'), at('locked', { runtime: 'codex' }), at('gone')];
const SKILLS = [skill('ship'), skill('ship', { runtime: 'codex' }), skill('hooked', { manual: true })];
const PROXY = { type: 'claudeai-proxy', url: 'https://mail', id: '1' };

interface Given {
  readonly on?: boolean;
  readonly signedIn?: () => boolean;
  readonly catalog?: 'none' | 'fails';
  readonly without?: readonly string[];
  readonly servers?: readonly McpServer[];
}
function search({ on = true, signedIn = () => false, catalog: which, without = [], servers = SERVERS }: Given = {}) {
  const connections = new ServerConnections(async (s) => {
    if (s.name === 'locked' && !signedIn()) throw new ServerError('needs-auth', 'It needs you to sign in.');
    if (s.name === 'gone') throw new ServerError('failed', 'Its program wasn’t found.');
    return { tools: async () => [{ name: 'list', inputSchema: { type: 'object' } }], call: async () => ({ content: [] }), close: async () => undefined, kill: () => undefined };
  });
  closing.push(() => connections.closeAll());
  const catalog = new CapabilityCatalog({ servers: async () => (which === 'fails' ? Promise.reject(new Error('no list')) : servers), skills: async () => SKILLS, accounts: () => [], connectors: async () => [{ name: 'claude.ai Mail', config: PROXY }] }, connections);
  const choice = new CapabilitySwitch(new SwitchFile(null));
  choice.change({ on, without });
  const said: string[] = [];
  const agents = new AgentSearch({ choice, catalog: () => (which === 'none' ? undefined : catalog), rank: async () => [], projectOf: () => '/work', say: (_channel, text) => void said.push(text) });
  return { agents, said, choice, connections };
}
const you = (runtime: string, extra: Partial<SearchingRun> = {}): SearchingRun => ({ requester: 'me', self: 'me', channel: 'ws:1', runtime, cwd: '/work', ...extra });
const input = (capabilities: AgentRunInput['capabilities'], extra: Partial<AgentRunInput> = {}): AgentRunInput => ({
  prompt: 'go', requesterName: 'me', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal,
  onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true, ownerMcp: true, board: {} as never, sentinelTools: {} as never,
  ...(capabilities ? { capabilities } : {}), ...extra,
});

async function claudeOptions(capabilities: AgentRunInput['capabilities'], extra: Partial<AgentRunInput> = {}): Promise<Options> {
  await createClaudeBackend({ cwd: process.cwd(), autoEdit: true, additionalDirectories: [], bridge: room }).run(input(capabilities, extra));
  return sdk.options.at(-1)!;
}
/** An option set as data: functions and live servers by name only. */
const asData = (o: object): unknown => JSON.parse(JSON.stringify(o, (key, v: unknown) => (typeof v === 'function' ? 'fn' : key === 'instance' || key === 'abortController' ? key : v)));

describe('Claude', () => {
  it('off, it starts as it always did', async () => {
    const before = asData(await claudeOptions(undefined));
    expect(asData(await claudeOptions(search({ on: false }).agents.forRun(you('claude'))))).toEqual(before);
    expect(before).toMatchObject({ settingSources: ['user'], skills: 'all', mcpServers: { linear: mine.servers.linear, locked: mine.servers.locked, beluga_sentinel: {} } });
    expect(before).not.toHaveProperty('strictMcpConfig');
    expect(before).not.toHaveProperty('settings');
  });

  it('on, only what the search has is gone: your hooks, settings and built-in tools stay', async () => {
    const before = await claudeOptions(undefined);
    const on = await claudeOptions(search().agents.forRun(you('claude')));
    // A server that needs a sign-in in Beluga, and a connector it can't describe, stay.
    expect(Object.keys(on.mcpServers!).sort()).toEqual(['beluga', 'beluga_board', 'beluga_tools', 'beluga_view', 'claude.ai Mail', 'locked']);
    expect(on.mcpServers!['claude.ai Mail']).toEqual(PROXY);
    expect(on).toMatchObject({ strictMcpConfig: true, settings: { skillOverrides: { ship: 'user-invocable-only' } } });
    expect((on.settings as { skillOverrides: object }).skillOverrides).not.toHaveProperty('hooked');
    // Everything else is as before.
    const rest = ({ mcpServers: _m, strictMcpConfig: _s, skills: _k, settings: _t, systemPrompt: _p, ...o }: Options): unknown => asData(o);
    expect(rest(on)).toEqual(rest(before));
    expect(on.disallowedTools ?? on.tools).toBeUndefined();
    expect((on.systemPrompt as { append: string }).append).toContain(CALL_TOOL);
  });

  it('a server stays its own until you sign in to it, and the next run has it through the search', async () => {
    let signed = false;
    const { agents, connections } = search({ signedIn: () => signed });
    expect(Object.keys((await claudeOptions(agents.forRun(you('claude')))).mcpServers!)).toContain('locked');
    signed = true;
    connections.reset(at('locked'));
    expect(Object.keys((await claudeOptions(agents.forRun(you('claude')))).mcpServers!)).not.toContain('locked');
  });

  it('a typed /name still goes to Claude Code as typed, and its own skills keep their names', async () => {
    await claudeOptions(search().agents.forRun(you('claude')), { prompt: '/ship it' });
    expect(JSON.stringify(sdk.prompts.at(-1))).toContain('/ship it');
    const stands = { skills: { claude: ['ship'], codex: [] }, keptSkills: { claude: ['hooked'], codex: [] } } as unknown as StandsIn;
    const { skills, settings } = withHiddenSkills({ skills: 'all' }, stands, ['ship', 'project:ship', 'loop', 'workflow-authoring', 'hooked']);
    expect(skills).toEqual(['workflow-authoring', 'hooked', 'project:hooked', 'loop']);
    expect(settings).toEqual({ skillOverrides: { loop: 'name-only', ship: 'user-invocable-only' } });
    // Not known yet what it has: nothing is left out unsaid.
    expect(withHiddenSkills({}, stands, undefined).skills).toBe('all');
  });

  it('the first run in a new home already leaves out the texts of its own skills, and asks Claude Code for their names once', async () => {
    vi.stubEnv('BELUGA_HOME', mkdtempSync(path.join(os.tmpdir(), 'new-home-')));
    sdk.skills = ['ship', 'loop', 'workflow-authoring'];
    const before = sdk.options.length;
    const { agents } = search();
    const runs = [await claudeOptions(agents.forRun(you('claude'))), await claudeOptions(agents.forRun(you('claude')))];
    const [asked, ...rest] = sdk.options.slice(before);
    expect(rest).toEqual(runs);
    // The one that only says what it has: no server of yours, no hook, and no model.
    expect(asked).toMatchObject({ mcpServers: {}, strictMcpConfig: true, persistSession: false, settings: { disableAllHooks: true, env: { ANTHROPIC_BASE_URL: expect.stringContaining('http://127.0.0.1:') } }, env: { ANTHROPIC_BASE_URL: expect.stringContaining('http://127.0.0.1:') } });
    for (const run of runs) {
      expect(run.skills).toEqual(['workflow-authoring', 'hooked', 'project:hooked', 'loop']);
      expect(run.settings).toEqual({ skillOverrides: { loop: 'name-only', ship: 'user-invocable-only' } });
      expect(run.env?.ANTHROPIC_BASE_URL).toBe(process.env.ANTHROPIC_BASE_URL);
    }
  });

  it('that question reaches no cloud and no gateway of yours, whatever your variables and settings say', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'claude-home-'));
    writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_BEDROCK_BASE_URL: 'https://cloud.test', MINE: '1' } }));
    const env = { CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_USE_BEDROCK: '1', AWS_BEARER_TOKEN_BEDROCK: 'k', ANTHROPIC_FOUNDRY_RESOURCE: 'r', ANTHROPIC_API_KEY: 'a', PATH: '/bin' };
    const here = toStandIn('http://127.0.0.1:1', env, path.join(home, 'none.json'))!;
    expect(here.env).toEqual({ CLAUDE_CONFIG_DIR: home, ANTHROPIC_API_KEY: 'a', PATH: '/bin', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' });
    expect(here.settings).toEqual({ env: { CLAUDE_CODE_USE_VERTEX: '', ANTHROPIC_BEDROCK_BASE_URL: '', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' } });
    // Your administrator's settings go over everything: nothing is asked then.
    const managed = path.join(home, 'managed-settings.json');
    writeFileSync(managed, JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } }));
    expect(toStandIn('http://127.0.0.1:1', env, managed)).toBeUndefined();

    vi.stubEnv('BELUGA_HOME', mkdtempSync(path.join(os.tmpdir(), 'new-home-')));
    for (const [k, v] of Object.entries({ CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_USE_BEDROCK: '1' })) vi.stubEnv(k, v);
    const before = sdk.options.length;
    await claudeOptions(search().agents.forRun(you('claude')));
    expect(sdk.options[before]!.env).not.toHaveProperty('CLAUDE_CODE_USE_BEDROCK');
    expect((sdk.options[before]!.settings as { env: object }).env).toMatchObject({ CLAUDE_CODE_USE_VERTEX: '' });
  });

  it('on another subscription, it keeps that account’s own connectors, and your settings over it still hide the skills', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'second-'));
    const capabilities = search().agents.forRun(you('claude'));
    await createClaudeBackend({ cwd: process.cwd(), autoEdit: true, additionalDirectories: [], bridge: room, signInEnv: () => ({ CLAUDE_CONFIG_DIR: dir }) }).run(input(capabilities));
    const on = sdk.options.at(-1)!;
    expect(on).not.toHaveProperty('strictMcpConfig');
    expect(Object.keys(on.mcpServers!)).toEqual(expect.arrayContaining(['beluga_tools', 'locked']));
    expect(Object.keys(on.mcpServers!)).not.toEqual(expect.arrayContaining(['linear']));
    expect(Object.keys(on.mcpServers!)).not.toContain('claude.ai Mail');
    expect(on.settings).toMatchObject({ env: { CLAUDE_CONFIG_DIR: dir }, skillOverrides: { ship: 'user-invocable-only' } });
  });

  it('when Claude Code can’t say its connectors, it keeps reading every server itself', async () => {
    const { agents } = search();
    const stands = async (): Promise<Options> => {
      const open = agents.forRun(you('claude'))!;
      return claudeOptions(async (suites) => Object.assign((await open(suites))!, { stands: { servers: { claude: ['linear'], codex: [] }, skills: { claude: [], codex: [] }, keptSkills: { claude: [], codex: [] }, same: () => false } }));
    };
    const on = await stands();
    expect(on.strictMcpConfig).toBeUndefined();
    expect(Object.keys(on.mcpServers!)).toEqual(expect.arrayContaining(['linear', 'locked']));
  });
});

describe('Codex', () => {
  const start = async (capabilities: AgentRunInput['capabilities'], more: FakeCodex['mcpServers'] = {}, projects?: string): Promise<{ config: Record<string, unknown>; developerInstructions: string }> => {
    const codex = new FakeCodex();
    Object.assign(codex.mcpServers, { linear: { url: 'https://linear/mcp', enabled: true }, locked: { url: 'https://locked/mcp', enabled: true }, ...more });
    if (projects) codex.projectServers = [projects];
    await createCodexBackend({ cwd: '/work', autoEdit: true, additionalDirectories: [], bridge: room, connect: codex.connect }).run(input(capabilities));
    const { config, ...rest } = codex.sent('thread/start')[0] as { config: Record<string, unknown>; developerInstructions: string };
    // Each run's tools have an address and a token of their own.
    return { ...rest, config: Object.fromEntries(Object.entries(config).map(([k, v]) => [k, k.startsWith('mcp_servers.beluga') ? 'ours' : v])) };
  };

  it('turns off only what its own folder’s configuration has and can be named there: another folder’s server starts no thread', async () => {
    const reach = (url: string) => ({ kind: 'http' as const, url, headers: {} });
    const servers = [...SERVERS, at('elsewhere', { runtime: 'codex' }), at('my.db', { runtime: 'codex', reach: reach('https://my-db/mcp') })];
    const on = await start(search({ servers }).agents.forRun(you('codex')), { 'my.db': { url: 'https://my-db/mcp', enabled: true } });
    expect(Object.keys(on.config).filter((k) => k.endsWith('.enabled'))).toEqual(['mcp_servers.linear.enabled']);
  });

  it('a server that the run’s own project changes stays Codex’s', async () => {
    const on = await start(search().agents.forRun(you('codex')), {}, 'linear');
    expect(on.config).not.toHaveProperty(['mcp_servers.linear.enabled']);
  });

  it('off, its thread starts as it always did; on, without the servers and the list of skills the search has', async () => {
    const before = await start(undefined);
    expect(await start(search({ on: false }).agents.forRun(you('codex')))).toEqual(before);
    const on = await start(search().agents.forRun(you('codex')));
    const { 'mcp_servers.beluga_sentinel': _sentinel, ...kept } = before.config;
    expect(on.config).toEqual({ ...kept, 'mcp_servers.beluga_tools': 'ours', 'mcp_servers.linear.enabled': false, 'skills.include_instructions': false });
    expect(on.developerInstructions).toContain(CALL_TOOL);
  });
});

describe('OpenCode and Copilot', () => {
  const stands = { servers: { claude: [], codex: [] }, skills: { claude: ['ship'], codex: ['ship'] }, keptSkills: { claude: [], codex: [] }, same: (s) => ('url' in s ? s.url === 'https://linear/mcp' && !s.headers?.Authorization : s.command.join(' ') === 'db --ro' && s.env?.DB !== 'dev') } satisfies StandsIn;
  const resolved = { mcp: { tickets: { type: 'remote', url: 'https://linear/mcp' }, db: { type: 'local', command: ['db', '--ro'] }, other: { type: 'local', command: ['x'] } }, permission: { skill: { secret: 'deny' as const } } };

  it('OpenCode leaves out the servers and skills the search has, and keeps its other rules', () => {
    expect(hiddenCopies(resolved, undefined)).toBeUndefined();
    const hidden = hiddenCopies(resolved, stands)!;
    const on = runConfig(resolved, { hidden }) as { mcp: unknown; permission: Record<string, unknown>; agent: Record<string, { permission: Record<string, unknown> }> };
    expect(on.mcp).toEqual({ tickets: { enabled: false }, db: { enabled: false } });
    for (const p of [on.permission, on.agent.build!.permission]) expect(p).toMatchObject({ skill: { '*': 'ask', secret: 'deny', ship: 'deny' }, bash: 'ask' });
    expect(runConfig(resolved, {})).not.toHaveProperty('mcp');
    expect((runConfig(resolved, {}) as typeof on).permission.skill).toEqual({ secret: 'deny' });
  });

  it('a copy with another variable or key is another server, and one with limits of its own stays', () => {
    const url = 'https://linear/mcp';
    const mcp = { dev: { type: 'local', command: ['db', '--ro'], environment: { DB: 'dev' } }, keyed: { type: 'remote', url, headers: { Authorization: 'Bearer mine' } }, linear: { type: 'remote', url }, db: { type: 'local', command: ['db', '--ro'], environment: { DB: 'prod' } } };
    const left = (over: object) => hiddenCopies({ mcp, ...over } as never, stands)!.servers;
    expect(left({})).toEqual(['linear', 'db']);
    expect(left({ permission: { linear_delete: 'deny' } })).toEqual(['db']);
    expect(left({ tools: { 'lin*': false }, agent: { plan: { permission: { 'db_*': 'ask' } } } })).toEqual([]);
    expect(left({ permission: { '*': 'ask', bash: 'deny', 'linear_*': 'allow' } })).toEqual(['linear', 'db']);
    const home = mkdtempSync(path.join(os.tmpdir(), 'copilot-'));
    mkdirSync(path.join(home, '.copilot'));
    writeFileSync(path.join(home, '.copilot', 'mcp-config.json'), JSON.stringify({ mcpServers: { dev: { command: 'db', args: ['--ro'], env: { DB: 'dev' } }, some: { command: 'db', args: ['--ro'], tools: ['read'] }, keyed: { url, headers: { Authorization: 'x' } }, all: { url, tools: ['*'] } } }));
    expect(hiddenServerArgs(stands, {}, home)).toEqual(['--disable-mcp-server', 'all']);
  });

  it('two databases with other variables never stand for each other', async () => {
    const db = (DB: string): McpServer => at('db', { reach: { kind: 'stdio', command: 'db', args: ['--ro'], env: { DB }, inherits: 'all' } });
    const desk = (await search({ servers: [db('prod'), at('web', { reach: { kind: 'http', url: 'https://web/mcp', headers: { 'X-Key': 'a' } } })] }).agents.forRun(you('opencode'))!({}))!;
    const { same } = desk.stands;
    expect([same({ command: ['db', '--ro'], env: { DB: 'prod' } }), same({ command: ['db', '--ro'], env: { DB: 'dev' } }), same({ command: ['db', '--ro'] })]).toEqual([true, false, false]);
    expect([same({ url: 'https://web/mcp/', headers: { 'x-key': 'a' } }), same({ url: 'https://web/mcp', headers: { 'X-Key': 'b' } }), same({ url: 'https://web/mcp' })]).toEqual([true, false, false]);
  });

  it('Copilot gets a flag for each such server', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'copilot-'));
    mkdirSync(path.join(home, '.copilot'));
    writeFileSync(path.join(home, '.copilot', 'mcp-config.json'), JSON.stringify({ mcpServers: { tickets: { type: 'http', url: 'https://linear/mcp' }, db: { command: 'db', args: ['--ro'] }, other: { command: 'x' } } }));
    expect(hiddenServerArgs(stands, {}, home)).toEqual(['--disable-mcp-server', 'tickets', '--disable-mcp-server', 'db']);
    expect(hiddenServerArgs(undefined, {}, home)).toEqual([]);
  });
});

describe('which runs search', () => {
  it('yours, unless the project is left out; never a friend’s, a guest’s or an external agent’s', () => {
    const { agents } = search();
    expect(agents.forRun(you('claude'))).toBeDefined();
    for (const who of [{ requester: 'bob' }, { guest: true }, { external: 'ext:1' }]) expect(agents.forRun(you('claude', who))).toBeUndefined();
    expect(search({ without: ['/work'] }).agents.forRun(you('claude'))).toBeUndefined();
  });

  it('switching back counts from the next run, with no restart', () => {
    const { agents, choice } = search();
    choice.change({ on: false });
    expect(agents.forRun(you('claude'))).toBeUndefined();
    choice.change({ on: true });
    expect(agents.forRun(you('claude'))).toBeDefined();
  });

  it('when the list fails, the run has its own tools, and the chat hears why once', async () => {
    const { agents, said } = search({ catalog: 'fails' });
    const before = asData(await claudeOptions(undefined));
    for (let i = 0; i < 2; i++) expect(asData(await claudeOptions(agents.forRun(you('claude'))))).toEqual(before);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('no list');
    // Its own connections are off: nothing to say, you turned them off.
    const off = search({ catalog: 'none' });
    expect([off.agents.forRun(you('claude')), off.said]).toEqual([undefined, []]);
  });

  it('when the search breaks in a run, a tool’s name still works, and the next run has its own tools', async () => {
    const { agents, said } = search();
    Object.assign((agents as unknown as { deps: object }).deps, { rank: () => Promise.reject(new Error('x')) });
    const desk = (await agents.forRun(you('claude'))!({}))!;
    expect((await desk.find('issues')).isError).toBe(true);
    expect((await desk.call({ tool: 'mcp__linear__list' }, {})).isError).toBeUndefined();
    expect(await agents.forRun(you('claude'))!({})).toBeUndefined();
    expect(said).toHaveLength(1);
    expect(await agents.forRun(you('claude'))!({})).toBeDefined();
  });
});

describe('what your agents have, asked often', () => {
  it('a run never waits for an old answer to be asked again, and a change in Codex’s settings counts at once', async () => {
    let now = 0;
    let changed = 'a';
    const asked: string[] = [];
    const sources = ownerSources({
      agent: () => ({ mcpEntries: async () => (asked.push(changed), [{ name: `db-${asked.length}`, config: { command: 'db' } }]) }),
      vars: () => ({}), home: mkdtempSync(path.join(os.tmpdir(), 'own-')), claudeSkills: async () => [], codexSkills: async () => [], accounts: () => [], codexChanged: () => changed, managed: '/none', now: () => now,
    });
    const names = async (): Promise<string[]> => (await sources.servers('/work')).filter((s) => s.runtime === 'codex').map((s) => s.name);
    expect(await names()).toEqual(['db-1']);
    now = 120_000;
    expect(await names()).toEqual(['db-1']);
    await vi.waitFor(async () => expect(await names()).toEqual(['db-2']));
    changed = 'b';
    expect(await names()).toEqual(['db-3']);
  });
});
