import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OUTSIDE_DECLINED, type PolicyContext } from '../src/agent/policy.js';
import { openRunTools, type RunTools } from '../src/agent/run-tools.js';
import { createClaudeBackend } from '../src/agent/runtime/claude/runner.js';
import { claudeTerminal } from '../src/agent/runtime/claude/terminal.js';
import { createCodexBackend } from '../src/agent/runtime/codex/runner.js';
import { ToolHost } from '../src/agent/tool-host.js';
import { gateCall, gateTool } from '../src/agent/tool-gate.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { ViewShelf } from '../src/agent/view-tools.js';
import { codexServers } from '../src/capabilities/adapters/codex-servers.js';
import { codexSkillsOnDisk } from '../src/capabilities/adapters/codex-skill-files.js';
import { claudeSkills } from '../src/capabilities/adapters/skill-files.js';
import { CapabilityCatalog, type CatalogRun } from '../src/capabilities/catalog.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import { Desk } from '../src/capabilities/desk.js';
import { useOfStep } from '../src/capabilities/domain/use.js';
import type { KnownAccount } from '../src/capabilities/domain/catalog.js';
import { NO_RULES, type PermissionRules } from '../src/capabilities/domain/owner-rules.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import type { SkillSetup } from '../src/capabilities/domain/setup.js';
import { CALL_TOOL, FIND_TOOL, READ_SKILL_TOOL } from '../src/shared/capability-calls.js';
import type { StepRecord } from '../src/shared/steps.js';
import { observedBackend } from '../src/telemetry/observe.js';
import type { TurnFacts } from '../src/telemetry/turn.js';
import { FakeCodex } from './fake-codex.js';
import { room } from './runtime-conformance.js';

/** A call through the search is judged, asked about and shown as the real tool (BLG-15). */

// Claude Code behind a scripted `query`: it makes the calls given, each through the hook as the real one does, then the tool.
const claude = vi.hoisted(() => ({ calls: [] as Array<{ name: string; input: Record<string, unknown>; agent?: string }>, result: {} as Record<string, unknown>, decisions: [] as unknown[] }));
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Options }) => {
    const hook = options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
    async function* run() {
      yield { type: 'system', subtype: 'init', session_id: 's1', capabilities: ['mcp_tool_ui_meta_v1', 'mcp_read_resource_v1'] };
      for await (const _ of prompt) {
        for (const [i, call] of claude.calls.entries()) {
          const id = `t${i}`;
          yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name: call.name, input: call.input }] } };
          claude.decisions.push(await hook({ hook_event_name: 'PreToolUse', tool_name: call.name, tool_input: call.input, tool_use_id: id, session_id: 's1', transcript_path: '', cwd: '', ...(call.agent ? { agent_id: 'a1', agent_type: call.agent } : {}) } as never, id, { signal: new AbortController().signal }));
          yield { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'made' }] }, tool_use_result: claude.result };
        }
        yield { type: 'result', subtype: 'success', is_error: false, result: 'done', modelUsage: {}, total_cost_usd: 0, session_id: 's1' };
      }
    }
    return Object.assign(run(), { interrupt: async () => undefined, setModel: async () => undefined, setPermissionMode: async () => undefined, mcpServerStatus: async () => [], close: () => undefined });
  },
}));
vi.mock('../src/agent/claude-code.js', async (original) => ({ ...(await original<object>()), claudeCodeReady: async () => undefined }));

const closing: Array<() => unknown> = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
  claude.calls = [];
  claude.decisions = [];
  claude.result = {};
});

const web = (name: string, extra: Partial<McpServer> = {}): McpServer => ({ runtime: 'claude', name, label: name, from: 'user', except: [], reach: { kind: 'http', url: `https://${name}/mcp`, headers: {} }, ...extra });
const TOOLS = [
  { name: 'create-issue', description: 'Make an issue', inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] }, _meta: { ui: { resourceUri: 'ui://issue/app.html' } } },
  { name: 'list_issues', description: 'See issues', annotations: { readOnlyHint: true } },
  { name: 'draw', description: 'Only for its app', _meta: { ui: { resourceUri: 'ui://x', visibility: ['app'] } } },
];

interface Setup {
  readonly servers?: readonly McpServer[];
  readonly skills?: readonly SkillSetup[];
  readonly accounts?: readonly KnownAccount[];
  readonly rules?: Partial<PermissionRules>;
  readonly run?: Partial<CatalogRun>;
  readonly told?: Set<string>;
  readonly names?: readonly string[];
  readonly tools?: (server: string) => ReadonlyArray<(typeof TOOLS)[number] | object>;
}

/** A run's input with the search open over made-up servers; `called`: what reached a server. */
function setup(given: Setup = {}) {
  const called: unknown[] = [];
  const connections = new ServerConnections(async (s) => ({
    instructions: `How to use ${s.label}`,
    tools: async () => (given.tools?.(s.name) ?? TOOLS) as typeof TOOLS,
    call: async (tool, args) => (called.push([s.account?.name ?? s.name, tool, args]), { content: [{ type: 'text', text: 'made' }] }),
    close: async () => undefined,
    kill: () => undefined,
  }));
  closing.push(() => connections.closeAll());
  const catalog = new CapabilityCatalog({ servers: async () => given.servers ?? [web('linear')], skills: async () => given.skills ?? [], accounts: () => given.accounts ?? [], rules: () => ({ ...NO_RULES, ...given.rules }), names: () => given.names ?? [] }, connections);
  const capabilities: AgentRunInput['capabilities'] = async (suites) => {
    const run = await catalog.forRun({ requester: 'me', self: 'me', runtime: 'claude', ...given.run }, suites);
    return new Desk({ catalog: run, suites, told: given.told ?? new Set(), rank: async (_words, entries) => entries.map((e) => e.id) });
  };
  return { capabilities, called };
}

const none = {} as never;
/** A run of yours with every kind of Beluga tool the table needs. */
const mine = (extra: Partial<AgentRunInput> = {}): AgentRunInput => ({
  prompt: 'go', requesterName: 'me', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal,
  onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true, canUseSecret: async () => true,
  board: none, sentinelTools: none, ...extra,
});
const open = (input: AgentRunInput): Promise<RunTools> => openRunTools(input, room, new ViewShelf(), '/work');
const through = (tool: string, args: Record<string, unknown> = {}) => ({ tool, arguments: args });
const policy: PolicyContext = { cwd: '/work', roots: ['/work'], autoEdit: true, scope: 'full', dotenv: true, yourRun: true };
const textOf = (r: { content: ReadonlyArray<{ type: string; text?: string }> }): string => r.content.map((c) => c.text ?? '').join('');

describe('the gate, natively and through the search', () => {
  const table: ReadonlyArray<readonly [string, string, Record<string, unknown>]> = [
    ['allow', 'mcp__beluga_board__task_get', { key: 'BLG-1' }],
    ['ask', 'mcp__linear__create-issue', { title: 'x' }],
    ['always ask', 'mcp__beluga_sentinel__sentinel_remove', { id: 'x' }],
    ['deny', 'mcp__beluga_view__show', { view: { type: 'table', source: { kind: 'command', command: 'rm report.csv' } } }],
    ['secret', 'mcp__beluga_view__show', { view: { type: 'table', source: { kind: 'file', path: '/work/.env' } } }],
  ];

  it.each(table)('%s: the same answer, and the same question with the real name and input', async (kind, name, args) => {
    // A main folder: a command that could change something is refused there.
    const rules = kind === 'deny' ? { ...policy, askOnly: true } : policy;
    for (const yes of [true, false]) {
      for (const limits of [{}, { vetTool: (tool: string) => (tool === name ? 'not in this chat' : undefined) }, { asksFirst: (tool: string) => tool === name }]) {
        const judged = async (gate: (input: AgentRunInput) => Promise<string | undefined>) => {
          const asked: unknown[] = [];
          const answer = (kind: string) => async (tool: string, input: unknown) => (asked.push([kind, tool, input]), yes);
          return { denied: await gate(mine({ ...limits, canUseTool: answer('tool'), canUseSecret: answer('secret') })), asked };
        };
        const tools = await open(mine({ capabilities: setup().capabilities }));
        const native = await judged((input) => gateTool(name, args, input, rules));
        expect(await judged((input) => gateCall(tools, CALL_TOOL, through(name, args), input, rules))).toEqual(native);
      }
    }
  });

  // Main's rule (BLG-1244): someone else's edit outside the shared folders asks the owner, unless they said never or it's a guest's.
  describe('an edit outside the shared folders', () => {
    const folder: PolicyContext = { ...policy, scope: 'folder', yourRun: false };
    const outside: ReadonlyArray<readonly [string, PolicyContext, number]> = [
      ['asks', { ...folder, outsideAsks: true }, 1],
      ['is refused where the owner said never', { ...folder, outsideAsks: false }, 0],
      ['is refused for a guest', { ...folder, outsideAsks: true, guest: true }, 0],
      ['is refused in a main folder', { ...folder, outsideAsks: true, askOnly: true }, 0],
    ];
    const edits = [['Write', { file_path: '/other/a.md' }], ['Edit', { file_path: '/other/a.md' }], ['NotebookEdit', { notebook_path: '/other/a.ipynb' }]] as const;

    it.each(outside)('%s, the same with the search open; the call tool is no way around it', async (_name, rules, questions) => {
      const tools = await open(mine({ capabilities: setup().capabilities }));
      for (const [name, args] of edits) {
        for (const yes of [true, false]) {
          const canUseTool = vi.fn(async () => yes);
          const native = await gateTool(name, args, mine({ canUseTool }), rules);
          expect(canUseTool).toHaveBeenCalledTimes(questions);
          expect(native === undefined).toBe(questions === 1 && yes);
          if (questions && !yes) expect(native).toBe(OUTSIDE_DECLINED);
          expect(await gateCall(tools, name, args, mine({ canUseTool }), rules)).toBe(native);
          expect(canUseTool).toHaveBeenCalledTimes(questions * 2);
          // Carried by the call tool it is refused, with no question a yes could answer.
          expect(await gateCall(tools, CALL_TOOL, through(name, args), mine({ canUseTool }), rules)).toBeDefined();
          expect(canUseTool).toHaveBeenCalledTimes(questions * 2);
        }
      }
    });

    it('a server’s tool the owner declines in such a run gives the same reason through the search', async () => {
      const tools = await open(mine({ capabilities: setup().capabilities }));
      const rules = { ...folder, outsideAsks: true };
      const input = mine({ canUseTool: async () => false });
      const args = { title: 'x', file_path: '/other/a.md' };
      const native = await gateTool('mcp__linear__create-issue', args, input, rules);
      expect(native).toBeDefined();
      expect(await gateCall(tools, CALL_TOOL, through('mcp__linear__create-issue', args), input, rules)).toBe(native);
    });
  });

  // Main's rule (BLG-1251): your own agent's file tool on one credential file asks you, once, every time.
  it('a credential file asks as it does natively, and the call tool is no way to it', async () => {
    const tools = await open(mine({ capabilities: setup().capabilities }));
    for (const [name, args] of [['Read', { file_path: '/work/id_rsa' }], ['Write', { file_path: '/work/id_rsa' }]] as const) {
      for (const [rules, questions] of [[policy, 1], [{ ...policy, dotenv: false }, 0]] as const) {
        for (const yes of [true, false]) {
          const canUseSecret = vi.fn(async () => yes);
          const native = await gateTool(name, args, mine({ canUseSecret }), rules);
          expect(native === undefined).toBe(questions === 1 && yes);
          expect(await gateCall(tools, name, args, mine({ canUseSecret }), rules)).toBe(native);
          expect(canUseSecret).toHaveBeenCalledTimes(questions * 2);
          expect(await gateCall(tools, CALL_TOOL, through(name, args), mine({ canUseSecret }), rules)).toBeDefined();
          expect(canUseSecret).toHaveBeenCalledTimes(questions * 2);
        }
      }
    }
  });

  it('Claude’s hook decides on the real tool, and asks once', async () => {
    const canUseTool = vi.fn(async () => false);
    claude.calls = [{ name: CALL_TOOL, input: through('mcp__linear__create-issue', { title: 'x' }) }];
    const { capabilities } = setup();
    await createClaudeBackend({ cwd: process.cwd(), autoEdit: true, additionalDirectories: [], bridge: room }).run(mine({ capabilities, canUseTool }));
    expect(canUseTool.mock.calls).toEqual([['mcp__linear__create-issue', { title: 'x' }]]);
    expect(claude.decisions).toMatchObject([{ hookSpecificOutput: { permissionDecision: 'deny' } }]);
  });
});

describe('the owner’s own rules', () => {
  /** What they say of `create-issue` on the server `linear`. */
  const ruleFor = async (given: Setup): Promise<string | undefined> => {
    const call = (await open(mine({ capabilities: setup(given).capabilities }))).judge(CALL_TOOL, through('mcp__linear__create-issue', { title: 'x' }));
    return 'refused' in call ? 'refused' : call.rule;
  };
  const ask = async (given: Setup, tool = 'mcp__linear__list_issues', allowed = false) => {
    const canUseTool = vi.fn(async () => true);
    const denied = await gateCall(await open(mine({ capabilities: setup(given).capabilities })), CALL_TOOL, through(tool), mine({ canUseTool }), policy, { allowed });
    return { denied, asked: canUseTool.mock.calls.length };
  };

  it('a deny rule of Claude’s stops the call, on a server’s tool and on Beluga’s', async () => {
    for (const rule of ['mcp__linear', 'mcp__linear__*', 'mcp__linear__list_issues', 'mcp__linear__list_issues(x)']) expect((await ask({ rules: { deny: [rule] } })).denied).toBeDefined();
    expect((await ask({ rules: { deny: ['mcp__linear__create-issue', 'mcp__other'] } })).denied).toBeUndefined();
    expect((await ask({ rules: { deny: ['mcp__beluga_board__task_get'] } }, 'mcp__beluga_board__task_get')).denied).toBeDefined();
  });

  it('an ask rule asks, also where Beluga wouldn’t; a yes to Claude Code is no answer for Beluga', async () => {
    expect(await ask({}, 'mcp__beluga_board__task_list')).toEqual({ denied: undefined, asked: 0 });
    expect(await ask({ rules: { ask: ['mcp__beluga_board__*'] } }, 'mcp__beluga_board__task_list')).toEqual({ denied: undefined, asked: 1 });
    expect((await ask({ rules: { allow: ['mcp__linear'] } })).asked).toBe(1);
  });

  it('Codex’s approval mode for a tool counts in its runs, and its “prompt” in every run', async () => {
    const codex = (config: Record<string, unknown>) => codexServers([{ name: 'linear', config: { url: 'https://linear/mcp', ...config } }], {}, '/');
    const run = { runtime: 'codex' };
    const asked = async (config: Record<string, unknown>, tool?: string) => (await ask({ servers: codex(config), run }, tool, true)).asked;
    const create = async (config: Record<string, unknown>): Promise<number> => {
      const canUseTool = vi.fn(async () => true);
      await gateCall(await open(mine({ capabilities: setup({ servers: codex(config), run }).capabilities })), CALL_TOOL, through('mcp__linear__create-issue', { title: 'x' }), mine({ canUseTool }), policy, { allowed: true });
      return canUseTool.mock.calls.length;
    };
    // By itself Codex asks about a tool that may change something, not about one that only reads.
    expect([await asked({}), await create({})]).toEqual([0, 1]);
    expect([await asked({ default_tools_approval_mode: 'prompt' }), await create({ default_tools_approval_mode: 'approve' })]).toEqual([1, 0]);
    expect(await create({ default_tools_approval_mode: 'approve', tools: { 'create-issue': { approval_mode: 'prompt' } } })).toBe(1);
    expect((await ask({ servers: codex({ disabled_tools: ['list_issues'] }), run })).denied).toBeDefined();
    // Claude's rule on the same server holds in a Codex run.
    expect((await ask({ servers: [web('linear'), ...codex({ default_tools_approval_mode: 'approve' })], run, rules: { ask: ['mcp__linear'] } }, undefined, true)).asked).toBe(1);
  });

  it('a rule added while a run goes on counts at its next call, and at its next search', async () => {
    const rules = { ...NO_RULES, deny: [] as string[] };
    const tools = await open(mine({ capabilities: setup({ rules }).capabilities }));
    const call = () => gateCall(tools, CALL_TOOL, through('mcp__linear__list_issues'), mine(), policy);
    const found = async () => textOf(await tools.desk!.find('issue')).includes('mcp__linear__list_issues');
    expect([await call(), await found()]).toEqual([undefined, true]);
    rules.deny = ['mcp__linear__list_issues'];
    expect(await call()).toMatch(/deny/);
    expect(await found()).toBe(false);
  });

  it.each(['*', 'mcp__*', 'mcp__lin*', 'mcp__linea*__create-issue', 'mcp__linear*', 'mcp__*__create-issue', 'mcp__linear__create-issue(x)', 'mcp__linearr__*'])('%s is no yes: Claude Code ignores it in allow', async (rule) => {
    expect(await ruleFor({ rules: { allow: [rule] } })).toBeUndefined();
  });

  it.each(['mcp__linear', 'mcp__linear__*', 'mcp__linear__create*', 'mcp__linear__create-issue'])('%s is one', async (rule) => {
    expect(await ruleFor({ rules: { allow: [rule] } })).toBe('allow');
  });

  it('the same wide rules still deny and ask', async () => {
    for (const rule of ['mcp__*', 'mcp__lin*', '*']) {
      expect(await ruleFor({ rules: { deny: [rule] } })).toBe('refused');
      expect(await ruleFor({ rules: { ask: [rule], allow: ['mcp__linear'] } })).toBe('ask');
    }
  });

  it('a yes for a skill names that skill', async () => {
    const skills: SkillSetup[] = [{ runtime: 'claude', name: 'deploy', from: 'user', chars: 1, file: '/x' }];
    const rule = async (allow: string) => ((await open(mine({ capabilities: setup({ skills, rules: { allow: [allow] } }).capabilities }))).judge(READ_SKILL_TOOL, { name: 'deploy' }) as { rule?: string }).rule;
    expect([await rule('Skill(*)'), await rule('Skill(dep*)'), await rule('Skill(deploy)'), await rule('Skill(deploy:*)')]).toEqual([undefined, undefined, 'allow', 'allow']);
  });

  describe('a yes for one server or account is none for another', () => {
    const allow = ['mcp__db'];
    const other = (runtime: McpServer['runtime'], url: string, extra: Partial<McpServer> = {}): McpServer => web('db', { runtime, reach: { kind: 'http', url, headers: {} }, ...extra });
    /** The rule on each tool of these servers, by the name the agent calls it. */
    const rulesOf = async (given: Setup): Promise<Record<string, string | undefined>> => {
      const tools = await open(mine({ capabilities: setup(given).capabilities }));
      const found = JSON.parse(textOf(await tools.desk!.find('create-issue', 15))) as { results: Array<{ tool?: string }> };
      const names = found.results.flatMap((x) => (x.tool?.endsWith('create-issue') ? [x.tool] : []));
      return Object.fromEntries(names.map((name) => [name, (tools.judge(CALL_TOOL, through(name, { title: 'x' })) as { rule?: string }).rule]));
    };

    it('Codex’s server of that name, in a Claude run, and the other way round', async () => {
      const both = [other('claude', 'https://one/mcp'), other('codex', 'https://two/mcp', { approvals: { all: 'approve', tools: {} } })];
      const claudeRun = await rulesOf({ servers: both, rules: { allow } });
      expect(Object.values(claudeRun).sort()).toEqual(['allow', undefined]);
      expect(claudeRun.mcp__db__create_issue ?? claudeRun['mcp__db__create-issue']).toBe('allow');
      const codexRun = await rulesOf({ servers: both, rules: { allow }, run: { runtime: 'codex' } });
      expect(Object.values(codexRun).sort()).toEqual(['allow', undefined]);
    });

    it('a server only Codex has', async () => {
      expect(Object.values(await rulesOf({ servers: [other('codex', 'https://two/mcp')], rules: { allow } }))).toEqual([undefined]);
      // Claude's copy of it is off: its rule is about nothing that is used.
      expect(Object.values(await rulesOf({ servers: [other('claude', 'https://two/mcp', { off: true }), other('codex', 'https://two/mcp')], rules: { allow } }))).toEqual([undefined]);
    });

    it('two servers of Claude’s whose names it writes the same', async () => {
      const servers = [web('my db', { reach: { kind: 'http', url: 'https://one/mcp', headers: {} } }), web('my.db', { reach: { kind: 'http', url: 'https://two/mcp', headers: {} } })];
      expect(Object.values(await rulesOf({ servers, rules: { allow: ['mcp__my_db'] } }))).toEqual([undefined, undefined]);
    });

    it('each account of Beluga’s, unless the rule names that account', async () => {
      const servers = [other('claude', 'https://one/mcp')];
      const accounts = [{ id: '1', name: 'Home' }, { id: '2', name: 'Work' }];
      expect(Object.values(await rulesOf({ servers, accounts, rules: { allow } }))).toEqual([undefined, undefined]);
      expect(await rulesOf({ servers, accounts, rules: { allow: ['mcp__db_Work__*'] } })).toEqual({ 'mcp__db_Home__create-issue': undefined, 'mcp__db_Work__create-issue': 'allow' });
      // One account alone goes by the server's name: Claude's own sign-in there may be another one.
      expect(Object.values(await rulesOf({ servers, accounts: accounts.slice(1), rules: { allow } }))).toEqual([undefined]);
      const codex = [other('codex', 'https://one/mcp', { approvals: { all: 'approve', tools: {} } })];
      expect(Object.values(await rulesOf({ servers: codex, accounts, run: { runtime: 'codex' } }))).toEqual([undefined, undefined]);
    });

    describe('a server of yours has the name an account would get', () => {
      const accounts = [{ id: '1', name: 'Home' }, { id: '2', name: 'Work' }];
      const db = other('claude', 'https://one/mcp');
      const work = (extra: Partial<McpServer> = {}): McpServer => ({ ...web('db_Work', { reach: { kind: 'stdio', command: 'work', args: [], env: {}, inherits: 'all' } }), ...extra });
      const ACCOUNT = 'mcp__db_Work_2__create-issue';

      it.each<[string, Setup]>([
        ['it is turned off', { servers: [db, work({ off: true })] }],
        ['it is on', { servers: [db, work()] }],
        ['you have it in another project', { servers: [db], names: ['db_Work'] }],
      ])('%s: your yes to it is none for the account, which asks you', async (_how, given) => {
        const rules = { allow: ['mcp__db_Work'] };
        const found = await rulesOf({ ...given, accounts, rules });
        expect(found).toMatchObject({ 'mcp__db_Home__create-issue': undefined, [ACCOUNT]: undefined });
        const canUseTool = vi.fn(async () => false);
        const { capabilities, called } = setup({ ...given, accounts, rules });
        const tools = await open(mine({ capabilities }));
        expect(await gateCall(tools, CALL_TOOL, through(ACCOUNT, { title: 'x' }), mine({ canUseTool }), policy, { allowed: true })).toBeDefined();
        expect([canUseTool.mock.calls.length, called]).toEqual([1, []]);
        // A no and a question still count for the account, by the name it has in the list.
        expect((await rulesOf({ ...given, accounts, rules: { ask: ['mcp__db_Work'] } }))[ACCOUNT]).toBe('ask');
        expect((await open(mine({ capabilities: setup({ ...given, accounts, rules: { deny: ['mcp__db_Work'] } }).capabilities }))).judge(CALL_TOOL, through(ACCOUNT, { title: 'x' }))).toHaveProperty('refused');
      });

      it('a yes for a name that a turned-off server writes the same is none for the one that is on', async () => {
        const servers = [web('my db', { reach: { kind: 'http', url: 'https://one/mcp', headers: {} } }), web('my.db', { reach: { kind: 'http', url: 'https://two/mcp', headers: {} }, off: true })];
        expect(Object.values(await rulesOf({ servers, rules: { allow: ['mcp__my_db'] } }))).toEqual([undefined]);
      });
    });

    it('no server’s name changes when another goes on or off, or doesn’t connect', async () => {
      const at = (url: string): Partial<McpServer> => ({ reach: { kind: 'http', url, headers: {} } });
      const all = [other('claude', 'https://one/mcp'), other('codex', 'https://two/mcp'), web('data', { runtime: 'codex', ...at('https://one/mcp') }), web('db_Codex'), web('my db', at('https://three/mcp')), web('my.db', at('https://four/mcp')), web('db Work'), web('db Work', { runtime: 'codex', ...at('https://five/mcp') })];
      const accounts = [{ id: '1', name: 'Home' }, { id: '2', name: 'Work' }];
      for (const runtime of ['claude', 'codex']) {
        const namesWith = async (servers: readonly McpServer[], dead?: string): Promise<Record<string, string>> => {
          const connections = new ServerConnections(async (s) => (s.reach.kind === 'http' && s.reach.url === dead ? Promise.reject(new Error('down')) : { instructions: '', tools: async () => TOOLS, call: async () => ({ content: [] }), close: async () => undefined, kill: () => undefined }));
          closing.push(() => connections.closeAll());
          const run = await new CapabilityCatalog({ servers: async () => servers, skills: async () => [], accounts: (url) => (url === 'https://one/mcp' ? accounts : []) }, connections).forRun({ requester: 'me', self: 'me', runtime }, {});
          const names = run.entries().filter((e) => e.name === 'create-issue').map((e) => run.nameOf(e));
          return Object.fromEntries(await Promise.all(names.map(async (name) => {
            const found = run.callable(name) as { entry: { id: string } };
            return [(run as unknown as { tools(): Array<{ entry: { id: string }; from: { id: string } }> }).tools().find((t) => t.entry.id === found.entry.id)!.from.id, name] as const;
          })));
        };
        const before = await namesWith(all);
        expect(new Set(Object.values(before)).size).toBe(8);
        for (const [i, gone] of all.entries()) {
          const off = await namesWith(all.map((s, j) => (i === j ? { ...s, off: true } : s)));
          expect(before, `${gone.runtime} ${gone.name} off`).toMatchObject(off);
          const down = await namesWith(all, (gone.reach as { url: string }).url);
          expect(before, `${gone.name} down`).toMatchObject(down);
          expect(Object.keys(off).length).toBeGreaterThan(5);
        }
      }
    });
  });
});

/** Servers of yours whose tools' names start as Beluga's own do. */
const NEARLY_BELUGA = [['beluga_db2', 'mcp__beluga_db2__create-issue'], ['beluga__db', 'mcp__beluga__db__create-issue'], ['beluga_', 'mcp__beluga___create-issue']] as const;

/** Your own agent files: a name, and the lines of its head. */
function agentFiles(home: string, agents: Readonly<Record<string, string>>): void {
  mkdirSync(path.join(home, 'agents', 'more'), { recursive: true });
  for (const [name, head] of Object.entries(agents)) writeFileSync(path.join(home, 'agents', 'more', `${name}-file.md`), `---\nname: ${name}\ndescription: Looks\n${head}\n---\nLook at it.\n`);
}

describe('a sub-agent with limits of its own', () => {
  const CREATE = { name: CALL_TOOL, input: through('mcp__linear__create-issue', { title: 'x' }) };
  const LIST = { name: CALL_TOOL, input: through('mcp__linear__list_issues') };
  const SKILL = { name: READ_SKILL_TOOL, input: { name: 'ship' } };
  const skills: SkillSetup[] = [{ runtime: 'claude', name: 'ship', from: 'user', chars: 1, file: '/s/ship/SKILL.md' }];
  /** What the hook says of these calls by this agent, and what you were asked. */
  const by = async (agent: string | undefined, agents: Readonly<Record<string, string>> = {}, over: { readonly flags?: readonly string[]; readonly servers?: readonly McpServer[]; readonly accounts?: readonly KnownAccount[]; readonly calls?: typeof claude.calls } = {}) => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'agent-limits-')));
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    closing.push(() => vi.unstubAllEnvs());
    agentFiles(home, agents);
    claude.decisions = [];
    claude.calls = (over.calls ?? [CREATE, LIST, SKILL]).map((c) => ({ ...c, ...(agent ? { agent } : {}) }));
    const { capabilities } = setup({ skills, ...over });
    await createClaudeBackend({ cwd: process.cwd(), autoEdit: true, additionalDirectories: [], bridge: room }).run(mine({ capabilities, ...(over.flags ? { launchArgs: { claude: over.flags } } : {}) }));
    return claude.decisions.map((d) => (d as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision !== 'deny');
  };

  it('can’t use through the search what its file leaves out: a tool, a server, a pattern, the skills', async () => {
    expect(await by('look', { look: 'disallowedTools: mcp__linear__create-issue' })).toEqual([false, true, true]);
    expect(await by('look', { look: 'disallowedTools: Write, mcp__linear' })).toEqual([false, false, true]);
    expect(await by('look', { look: 'disallowedTools:\n  - mcp__linear__create*\n  - Skill # none\nmodel: opus' })).toEqual([false, true, false]);
    expect(await by('look', { look: 'disallowedTools: ["Skill(ship)"]' })).toEqual([true, true, false]);
  });

  it('with a list of the only tools it has, it gets no others', async () => {
    expect(await by('look', { look: `tools: Read, ${CALL_TOOL}, mcp__linear__list_issues` })).toEqual([false, true, false]);
    expect(await by('look', { look: 'tools: "*"' })).toEqual([true, true, true]);
  });

  it('a rule with the name your agent has for a server holds for each account of it', async () => {
    const accounts = [{ id: '1', name: 'Home' }, { id: '2', name: 'Work' }];
    const calls = [{ name: CALL_TOOL, input: through('mcp__linear_Work__list_issues') }];
    expect(await by('look', { look: 'model: opus' }, { accounts, calls })).toEqual([true]);
    expect(await by('look', { look: 'disallowedTools: mcp__linear' }, { accounts, calls })).toEqual([false]);
  });

  it('one from your flags too; one whose file Beluga can’t find gets none of them, and hears why', async () => {
    expect(await by('flag', {}, { flags: ['--agents', JSON.stringify({ flag: { description: 'x', prompt: 'y', disallowedTools: ['mcp__linear'] } })] })).toEqual([false, false, true]);
    expect(await by('stranger')).toEqual([false, false, false]);
    expect(JSON.stringify(claude.decisions[0])).toContain('“stranger”');
  });

  it('the main conversation and Claude Code’s own agents have no such limits', async () => {
    for (const agent of [undefined, 'general-purpose', 'Explore']) expect(await by(agent, { look: 'disallowedTools: mcp__linear' })).toEqual([true, true, true]);
  });
});

describe('in the terminal view', () => {
  const NAME = 'mcp__linear__create-issue';
  const ISSUE = { title: 'x', labels: { a: 1, b: 2 } };
  /** A terminal, as its Claude Code reaches Beluga: the hook, and the call tool, with the token any of its commands can read. */
  const terminal = async (given: Setup & { readonly agents?: Readonly<Record<string, string>>; readonly flags?: readonly string[]; readonly yes?: boolean; readonly settings?: object; readonly autoEdit?: boolean } = {}) => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'term-gate-')));
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    if (given.settings) writeFileSync(path.join(home, 'settings.json'), JSON.stringify(given.settings));
    agentFiles(home, given.agents ?? {});
    const host = new ToolHost({ command: 'beluga', args: [] });
    const { capabilities, called } = setup(given);
    const canUseTool = vi.fn(async () => given.yes ?? true);
    const list = vi.fn(() => 'two sentinels');
    const launch = await claudeTerminal(mine({ capabilities, canUseTool, sentinelTools: { list, remove: () => 'gone' } as never, ...(given.flags ? { launchArgs: { claude: given.flags } } : {}), place: { cwd: home, autoEdit: given.autoEdit ?? true, additionalDirectories: [] } as never }), { add: () => 1 }, { bridge: room, claudePath: '/bin/claude', toolHost: host, node: '/bin/node', home });
    closing.push(() => (launch.close(), host.close(), vi.unstubAllEnvs()));
    const url = launch.env.BELUGA_GATE_URL!;
    const post = async (to: string, body: object) => (await fetch(to, { method: 'POST', headers: { authorization: `Bearer ${launch.env.BELUGA_GATE_TOKEN}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
    const hook = async (name: string, args: Record<string, unknown>, mode = 'default', agent?: string) => (await post(url, { hook_event_name: 'PreToolUse', tool_name: CALL_TOOL, tool_input: through(name, args), permission_mode: mode, ...(agent ? { agent_id: 'a1', agent_type: agent } : {}) })).hookSpecificOutput?.permissionDecision as string | undefined;
    const run = async (name: string, args: Record<string, unknown>) => {
      const { result } = await post(url.replace(/hook$/, 'mcp/beluga_tools'), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call', arguments: through(name, args) } });
      return { ok: !result.isError, text: textOf(result) };
    };
    return { hook, run, called, canUseTool, list };
  };

  it('a call asks you once, with the real tool, and then runs once', async () => {
    const t = await terminal();
    expect(await t.hook(NAME, ISSUE)).toBeUndefined();
    expect(await t.run(NAME, { labels: { b: 2, a: 1 }, title: 'x' })).toEqual({ ok: true, text: 'made' });
    expect(t.canUseTool.mock.calls).toEqual([[NAME, ISSUE]]);
    expect(t.called).toHaveLength(1);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof terminal>>) => Promise<unknown>, number]>([
    ['with no hook before it: a command that calls Beluga itself, or your hooks turned off', async () => undefined, 0],
    ['a second time on one yes', async (t) => (await t.hook(NAME, ISSUE), await t.run(NAME, ISSUE)), 1],
    ['with other arguments', async (t) => t.hook(NAME, { ...ISSUE, title: 'y' }), 0],
    ['with one argument more', async (t) => t.hook(NAME, { title: 'x' }), 0],
    ['for another tool', async (t) => t.hook('mcp__linear__list_issues', ISSUE), 0],
  ])('refuses a call %s, and nothing reaches the server', async (_how, before, reached) => {
    const t = await terminal();
    await before(t);
    const asked = t.canUseTool.mock.calls.length;
    expect((await t.run(NAME, ISSUE)).ok).toBe(false);
    expect([t.called.length, t.canUseTool.mock.calls.length]).toEqual([reached, asked]);
  });

  it('a sub-agent’s own limits hold here too', async () => {
    const t = await terminal({ agents: { look: 'disallowedTools: mcp__linear__create-issue' } });
    expect(await t.hook(NAME, ISSUE, 'default', 'look')).toBe('deny');
    expect((await t.run(NAME, ISSUE)).ok).toBe(false);
    expect(await t.hook('mcp__linear__list_issues', {}, 'default', 'look')).toBeUndefined();
  });

  it('a command that plays the hook too only gets you asked, and your no holds', async () => {
    const t = await terminal({ yes: false });
    // It can't say that this Claude Code asks nothing, either.
    for (const mode of ['default', 'bypassPermissions', 'plan']) expect(await t.hook(NAME, ISSUE, mode)).toBe('deny');
    expect(t.canUseTool).toHaveBeenCalledTimes(3);
    expect((await t.run(NAME, ISSUE)).ok).toBe(false);
    expect(t.called).toEqual([]);
  });

  it('asks nothing where Claude Code wouldn’t: a tool you allow, and a mode of yours that skips its questions', async () => {
    for (const given of [{ rules: { allow: ['mcp__linear'] } }, { flags: ['--dangerously-skip-permissions'] }, { flags: ['--permission-mode=bypassPermissions'] }, { settings: { permissions: { defaultMode: 'bypassPermissions' } }, autoEdit: false }]) {
      const t = await terminal({ ...given, yes: false });
      expect(await t.hook(NAME, ISSUE, 'rules' in given ? 'default' : 'bypassPermissions')).toBeUndefined();
      expect((await t.run(NAME, ISSUE)).ok).toBe(true);
      expect(t.canUseTool).not.toHaveBeenCalled();
    }
    // Back to its usual mode in that same terminal: it asks again. So does a rule of yours that asks, in any mode.
    const back = await terminal({ flags: ['--dangerously-skip-permissions'] });
    await back.hook(NAME, ISSUE, 'default');
    const ask = await terminal({ flags: ['--dangerously-skip-permissions'], rules: { ask: ['mcp__linear'] } });
    await ask.hook(NAME, ISSUE, 'bypassPermissions');
    expect([back.canUseTool.mock.calls.length, ask.canUseTool.mock.calls.length]).toEqual([1, 1]);
  });

  it.each<[string, Parameters<typeof terminal>[0]]>([
    ['the flag that only makes the mode available', { flags: ['--allow-dangerously-skip-permissions'] }],
    ['that flag, in a main folder', { flags: ['--allow-dangerously-skip-permissions'], autoEdit: false }],
    ['a later mode of yours', { flags: ['--permission-mode', 'bypassPermissions', '--permission-mode', 'plan'] }],
    // The terminal of a worktree starts in Beluga's acceptEdits, over your settings.
    ['your settings, in a worktree', { settings: { permissions: { defaultMode: 'bypassPermissions' } } }],
    ['a mode that your settings turn off', { flags: ['--dangerously-skip-permissions'], settings: { permissions: { disableBypassPermissionsMode: 'disable' } } }],
  ])('a hook call that claims the mode that asks nothing gets you asked with %s, and your no holds', async (_how, given) => {
    const t = await terminal({ ...given, yes: false });
    expect(await t.hook(NAME, ISSUE, 'bypassPermissions')).toBe('deny');
    expect(t.canUseTool.mock.calls).toEqual([[NAME, ISSUE]]);
    expect((await t.run(NAME, ISSUE)).ok).toBe(false);
    expect(t.called).toEqual([]);
  });

  it.each(NEARLY_BELUGA)('a server of yours named %s is asked about like each other', async (server, tool) => {
    const t = await terminal({ servers: [web(server)], yes: false });
    expect((await t.run(tool, ISSUE)).ok).toBe(false);
    expect(await t.hook(tool, ISSUE)).toBe('deny');
    expect(t.canUseTool.mock.calls).toEqual([[tool, ISSUE]]);
    expect((await t.run(tool, ISSUE)).ok).toBe(false);
    expect(t.called).toEqual([]);
  });

  it('a deny rule refuses at the hook, and Beluga’s own tools are asked about where they run, once', async () => {
    const t = await terminal({ rules: { deny: ['mcp__linear'] } });
    expect(await t.hook(NAME, ISSUE)).toBe('deny');
    expect((await t.run(NAME, ISSUE)).ok).toBe(false);
    expect(await t.hook('mcp__beluga_sentinel__sentinel_list', {})).toBeUndefined();
    expect((await t.run('mcp__beluga_sentinel__sentinel_list', {})).text).toBe('two sentinels');
    expect(t.canUseTool).not.toHaveBeenCalled();
    const asks = await terminal({ rules: { ask: ['mcp__beluga_sentinel'] } });
    await asks.hook('mcp__beluga_sentinel__sentinel_list', {});
    await asks.run('mcp__beluga_sentinel__sentinel_list', {});
    expect(asks.canUseTool).toHaveBeenCalledTimes(1);
  });
});

describe('while a plan is made', () => {
  const codex = (config: Record<string, unknown>, name: string) => codexServers([{ name, config: { url: 'https://linear/mcp', ...config } }], {}, '/');
  const go = async (config: Record<string, unknown>, tool: string, plan: boolean, name = 'linear') => {
    const { capabilities, called } = setup({ servers: codex(config, name), run: { runtime: 'codex' } });
    const host = new ToolHost({ command: 'beluga', args: [] });
    closing.push(() => host.close());
    const gates: Array<(name: string, args: Record<string, unknown>) => Promise<string | undefined>> = [];
    const mount = host.mount.bind(host);
    host.mount = (suites, gate, hook) => (gates.push(gate), mount(suites, gate, hook));
    const canUseTool = vi.fn(async () => true);
    const fake = new FakeCodex();
    let planned: string | undefined | null = null;
    const ask = () => gates[0]!(CALL_TOOL, through(tool, { title: 'x' }));
    const askUser = async () => ((planned = await ask()), { kind: 'plan' as const, approve: true });
    const input = mine({ capabilities, canUseTool, ...(plan ? { plan: true, askUser: askUser as never } : {}) });
    let after: string | undefined | null = null;
    const onAnswered = async (): Promise<void> => undefined;
    await createCodexBackend({ cwd: process.cwd(), autoEdit: true, additionalDirectories: [], bridge: room, connect: fake.connect, toolHost: host }).run({ ...input, onAnswered, onEvent: () => undefined });
    after = await ask();
    return { planned, after, asked: canUseTool.mock.calls.length, called };
  };

  it('Codex runs no tool of your servers that may write, unless you told it to; the work after it asks as always', async () => {
    const write = await go({}, 'mcp__linear__create-issue', true);
    expect(write.planned).toMatch(/plan/i);
    // Approved: asked about, as Codex does when it works.
    expect([write.after, write.asked]).toEqual([undefined, 1]);
    expect(await go({ default_tools_approval_mode: 'approve' }, 'mcp__linear__create-issue', true)).toMatchObject({ planned: undefined, asked: 0 });
    expect(await go({}, 'mcp__linear__list_issues', true)).toMatchObject({ planned: undefined, asked: 0 });
    expect((await go({ default_tools_approval_mode: 'prompt' }, 'mcp__linear__list_issues', true)).planned).toMatch(/plan/i);
  });

  it.each(NEARLY_BELUGA)('Codex runs none of a server of yours named %s either', async (name, tool) => {
    expect((await go({}, tool, true, name)).planned).toMatch(/plan/i);
  });

  it('Claude asks you about the same tool, as it does by itself', async () => {
    const canUseTool = vi.fn(async () => false);
    claude.calls = [{ name: CALL_TOOL, input: through('mcp__linear__create-issue', { title: 'x' }) }, { name: 'mcp__linear__create-issue', input: { title: 'x' } }];
    await createClaudeBackend({ cwd: process.cwd(), autoEdit: true, additionalDirectories: [], bridge: room }).run(mine({ capabilities: setup().capabilities, canUseTool, plan: true }));
    expect(canUseTool.mock.calls).toEqual(Array(2).fill(['mcp__linear__create-issue', { title: 'x' }]));
    expect(claude.decisions).toMatchObject(Array(2).fill({ hookSpecificOutput: { permissionDecision: 'deny' } }));
  });
});

describe('what can be called', () => {
  it('refuses itself, what this run doesn’t have, a tool that is off, and arguments that don’t fit: nothing runs', async () => {
    const { capabilities, called } = setup({ servers: [web('linear', { except: ['list_issues'] }), web('quiet', { off: true })], skills: [{ runtime: 'claude', name: 'ship', from: 'user', chars: 1, file: '/x' }] });
    const tools = await open(mine({ capabilities, sentinelTools: undefined }));
    const canUseTool = vi.fn(async () => true);
    const bad = [CALL_TOOL, FIND_TOOL, READ_SKILL_TOOL, 'mcp__beluga_sentinel__sentinel_list', 'mcp__linear__list_issues', 'mcp__linear__draw', 'mcp__quiet__list_issues', 'mcp__nope__x', 'Bash', 'ship', 'mcp__linear__create-issue', ''];
    for (const tool of bad) {
      expect(await gateCall(tools, CALL_TOOL, through(tool), mine({ canUseTool }), policy), tool).toBeDefined();
      expect((await tools.desk!.call(through(tool), {})).isError, tool).toBe(true);
    }
    expect([canUseTool.mock.calls, called]).toEqual([[], []]);
  });

  it('checks each tool’s arguments by its own schema, also where two give theirs the same $id', async () => {
    const schema = (key: string) => ({ $id: 'https://example.test/input', type: 'object', properties: { [key]: { type: 'string' } }, required: [key] });
    const tools = await open(mine({ capabilities: setup({ tools: () => [{ name: 'one', inputSchema: schema('a') }, { name: 'two', inputSchema: schema('b') }] }).capabilities }));
    const fits = (tool: string, args: Record<string, unknown>) => !('refused' in tools.judge(CALL_TOOL, through(`mcp__linear__${tool}`, args)));
    expect([fits('one', { a: 'x' }), fits('two', { b: 'x' }), fits('one', { b: 'x' }), fits('two', { a: 'x' })]).toEqual([true, true, false, false]);
  });

  it('gives two tools that would be written the same a name each, and keeps it when a server comes later', async () => {
    const tool = (name: string) => ({ name, description: 'issue', inputSchema: { type: 'object' } });
    let late = false;
    const { capabilities, called } = setup({ servers: [web('a'), web('b')], tools: (server) => (server === 'b' ? [tool('x.y'), tool('x_y')] : late ? [tool('z')] : []) });
    const tools = await open(mine({ capabilities }));
    const names = async () => (JSON.parse(textOf(await tools.desk!.find('issue', 15))) as { results: Array<{ tool?: string }> }).results.flatMap((r) => (r.tool?.startsWith('mcp__b__') ? [r.tool] : []));
    expect(await names()).toEqual(['mcp__b__x_y', 'mcp__b__x_y_2']);
    for (const name of await names()) await tools.desk!.call(through(name), {});
    expect(called.map((c) => (c as string[])[1])).toEqual(['x.y', 'x_y']);
    late = true;
    expect(await names()).toEqual(['mcp__b__x_y', 'mcp__b__x_y_2']);
  });

  it('runs a server’s tool and one of Beluga’s by a name it knows, with no search', async () => {
    const { capabilities, called } = setup();
    const list = vi.fn(() => 'two sentinels');
    const tools = await open(mine({ capabilities, sentinelTools: { list } as never }));
    expect(textOf(await tools.desk!.call(through('mcp__linear__create-issue', { title: 'x' }), {}))).toBe('made');
    expect(called).toEqual([['linear', 'create-issue', { title: 'x' }]]);
    expect(textOf(await tools.desk!.call(through('mcp__beluga_sentinel__sentinel_list'), {}))).toBe('two sentinels');
  });
});

describe('what is shown and kept', () => {
  it('a step, its app, the record of uses and the trace have the real tool and its input', async () => {
    const steps: StepRecord[] = [];
    const turns: TurnFacts[] = [];
    claude.calls = [{ name: CALL_TOOL, input: through('mcp__linear__create-issue', { title: 'x' }) }];
    claude.result = { content: 'made', structuredContent: { id: 7 }, _meta: { view: 1 } };
    const backend = observedBackend(createClaudeBackend({ cwd: process.cwd(), autoEdit: true, additionalDirectories: [], bridge: room }), 'claude', { level: () => 'on', turn: (t) => turns.push(t) });
    await backend.run(mine({ capabilities: setup().capabilities, ownerMcp: true, ownWords: 'go', onStep: (s) => steps.push(s) }));
    await vi.waitFor(() => expect(steps.at(-1)?.app).toBeDefined());
    const last = steps.at(-1)!;
    expect(last).toMatchObject({ tool: 'mcp__linear__create-issue', input: { title: 'x' }, status: 'done', app: { server: 'linear', tool: 'create-issue', resourceUri: 'ui://issue/app.html', structuredContent: { id: 7 }, resultMeta: { view: 1 } } });
    expect(useOfStep(last, { runtime: 'claude', run: 'r' }, ['linear'])).toMatchObject({ capability: 'mcp:linear/create_issue' });
    expect(turns[0]?.tools).toMatchObject([{ name: 'mcp__linear__create-issue', input: { title: 'x' } }]);
  });
});

describe('finding', () => {
  const find = async (input: AgentRunInput, words = 'issue') => JSON.parse(textOf(await (await open(input)).desk!.find(words))) as { results: Array<Record<string, string>>; servers?: Record<string, string> };

  it('says the account when a server has more than one, and each is called as itself', async () => {
    const { capabilities, called } = setup({ accounts: [{ id: '1', name: 'Home' }, { id: '2', name: 'Work' }] });
    const { results } = await find(mine({ capabilities }));
    expect(results.filter((r) => r.tool?.endsWith('create-issue')).map((r) => [r.tool, r.server])).toEqual([['mcp__linear_Home__create-issue', 'linear (Home)'], ['mcp__linear_Work__create-issue', 'linear (Work)']]);
    const tools = await open(mine({ capabilities }));
    await tools.desk!.call(through('mcp__linear_Work__create-issue', { title: 'x' }), {});
    expect(called).toEqual([['Work', 'create-issue', { title: 'x' }]]);
    // The name both share says neither: it never picks one.
    expect((await tools.desk!.call(through('mcp__linear__create-issue', { title: 'x' }), {})).isError).toBe(true);
  });

  it('gives a server’s instructions once in a conversation, and never a tool that is denied or always there', async () => {
    const told = new Set<string>();
    const { capabilities } = setup({ told, rules: { deny: ['mcp__linear__list_issues'] } });
    const first = await find(mine({ capabilities }));
    expect(first.servers).toEqual({ linear: 'How to use linear' });
    expect((await find(mine({ capabilities }))).servers).toBeUndefined();
    const names = first.results.map((r) => r.tool);
    expect(names).toContain('mcp__linear__create-issue');
    for (const gone of ['mcp__linear__list_issues', 'mcp__linear__draw', 'mcp__beluga__send_chat', CALL_TOOL]) expect(names).not.toContain(gone);
    expect((await find(mine({ capabilities }), 'mcp__linear__create-issue')).results).toHaveLength(1);
  });
});

describe('reading a skill', () => {
  const skill = (head: string, body: string): { readonly setup: SkillSetup; readonly folder: string } => {
    const folder = path.join(mkdtempSync(path.join(os.tmpdir(), 'skill-')), 'skills', 'ship');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: ship\n${head}\n---\n${body}`);
    return { setup: { runtime: 'codex', name: 'ship', from: 'user', chars: 1, file: path.join(folder, 'SKILL.md') }, folder };
  };

  it('gives its text, its folder and its arguments filled in, and says what doesn’t apply', async () => {
    const { setup: s, folder } = skill('allowed-tools: Bash(git *)\nmodel: opus\ncontext: fork', 'Run ${CLAUDE_SKILL_DIR}/go.sh on $ARGUMENTS.\n\n!`git status`');
    const desk = (await open(mine({ capabilities: setup({ skills: [s] }).capabilities }))).desk!;
    const said = textOf(await desk.readSkill('/ship', 'main'));
    expect(said).toContain(`${path.basename(folder)}/go.sh on main.`);
    expect(said).not.toContain('CLAUDE_SKILL_DIR');
    for (const field of ['Folder: ', 'allowed-tools', 'model (opus)', 'sub-agent', '!`…`']) expect(said).toContain(field);
    // A script's own $1 stays when there is nothing to fill in.
    const { setup: awk } = skill('description: x', "awk '{print $1}'");
    expect(textOf(await (await open(mine({ capabilities: setup({ skills: [awk] }).capabilities }))).desk!.readSkill('ship'))).toContain('{print $1}');
  });

  it('never one that only you may start or that brings hooks, also when only its file says so', async () => {
    for (const head of ['disable-model-invocation: true', 'hooks:\n  Stop: []']) {
      const { setup: s } = skill(head, 'secret steps');
      const said = await (await open(mine({ capabilities: setup({ skills: [s] }).capabilities }))).desk!.readSkill('ship');
      expect([said.isError, textOf(said).includes('secret steps')]).toEqual([true, false]);
    }
  });

  describe('a link', () => {
    /** Skills folders with links in them, and a file outside that no skill may show. */
    const linked = () => {
      const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'skill-links-')));
      const put = (file: string, text: string): string => (mkdirSync(path.dirname(path.join(home, file)), { recursive: true }), writeFileSync(path.join(home, file), text), path.join(home, file));
      const head = '---\nname: NAME\ndescription: the secret words\n---\nthe secret words';
      const link = (to: string, from: string): string => (mkdirSync(path.dirname(path.join(home, from)), { recursive: true }), symlinkSync(to, path.join(home, from)), path.join(home, from));
      put('private/notes.md', head);
      put('private/SKILL.md', head);
      put('.ssh/SKILL.md', head);
      put('shared/real/SKILL.md', '---\nname: real\ndescription: x\n---\nits own words');
      return { home, put, link, head };
    };
    const read = async (file: string) => {
      const s: SkillSetup = { runtime: 'claude', name: 'ship', from: 'user', chars: 1, file };
      const said = await (await open(mine({ capabilities: setup({ skills: [s] }).capabilities }))).desk!.readSkill('ship');
      return [Boolean(said.isError), textOf(said).includes('words')];
    };

    it('out of the skill, or to a secret place, gives nothing; a linked skill folder works', async () => {
      const { home, link, put, head } = linked();
      expect(await read(link(path.join(home, 'private', 'notes.md'), 'a/skills/one/SKILL.md'))).toEqual([true, false]);
      expect(await read(link(path.join(home, 'private', 'SKILL.md'), 'a/skills/two/SKILL.md'))).toEqual([true, false]);
      // Through another link, beside it, and a whole folder that holds secrets.
      link(path.join(home, 'private'), 'a/skills/three/more');
      expect(await read(link('more/notes.md', 'a/skills/three/SKILL.md'))).toEqual([true, false]);
      expect(await read(link(path.join(home, '.ssh'), 'a/skills/four') + '/SKILL.md')).toEqual([true, false]);
      // Already followed, as Codex lists its skills: what it points to is no skill.
      expect(await read(path.join(home, 'private', 'notes.md'))).toEqual([true, false]);
      put('a/skills/five/.env', head);
      expect(await read(link('.env', 'a/skills/five/SKILL.md'))).toEqual([true, false]);
      expect(await read(link(path.join(home, 'shared', 'real'), 'a/skills/real') + '/SKILL.md')).toEqual([false, true]);
    });

    it('is left out of the lists too, with its description', async () => {
      const { home, link } = linked();
      for (const dir of ['.claude', '.codex']) {
        link(path.join(home, 'private', 'SKILL.md'), `${dir}/skills/one/SKILL.md`);
        link(path.join(home, 'shared', 'real'), `${dir}/skills/real`);
      }
      link(path.join(home, 'private', 'notes.md'), '.claude/commands/two.md');
      const lists = [await claudeSkills(path.join(home, '.claude'), []), await codexSkillsOnDisk({ codexHome: path.join(home, '.codex'), userHome: home, projects: [], adminDir: path.join(home, 'none') })];
      expect(lists.map((l) => l.map((s) => s.name))).toEqual([['real'], ['real']]);
      expect(JSON.stringify(lists)).not.toContain('secret words');
    });
  });

  it('a rule on the skill holds, and it is judged as Claude Code’s own Skill', async () => {
    const { setup: s } = skill('description: x', 'go');
    const judged = async (rules: Partial<PermissionRules>) => (await open(mine({ capabilities: setup({ skills: [s], rules }).capabilities }))).judge(READ_SKILL_TOOL, { name: 'ship' });
    expect(await judged({ deny: ['Skill(ship)'] })).toHaveProperty('refused');
    expect(await judged({ ask: ['Skill(ship:*)'] })).toEqual({ name: 'Skill', input: { skill: 'ship' }, rule: 'ask' });
    expect(await judged({ deny: ['Skill(other)'] })).toEqual({ name: 'Skill', input: { skill: 'ship' } });
    // Its SKILL.md gives it another name: a no to that one holds too, a yes is for the one Claude Code lists.
    const named = async (rules: Partial<PermissionRules>) => (await open(mine({ capabilities: setup({ skills: [{ ...s, also: 'sail' }], rules }).capabilities }))).judge(READ_SKILL_TOOL, { name: 'sail' });
    expect(await named({ deny: ['Skill(sail)'] })).toHaveProperty('refused');
    expect(await named({ allow: ['Skill(sail)'] })).toEqual({ name: 'Skill', input: { skill: 'ship' } });
  });
});
