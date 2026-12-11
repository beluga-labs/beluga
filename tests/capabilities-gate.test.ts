import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OUTSIDE_DECLINED, type PolicyContext } from '../src/agent/policy.js';
import { openRunTools, type RunTools } from '../src/agent/run-tools.js';
import { createClaudeBackend } from '../src/agent/runtime/claude/runner.js';
import { terminalHookAnswer } from '../src/agent/terminal-hook.js';
import { gateCall, gateTool } from '../src/agent/tool-gate.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { ViewShelf } from '../src/agent/view-tools.js';
import { codexServers } from '../src/capabilities/adapters/codex-servers.js';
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
import { room } from './runtime-conformance.js';

/** A call through the search is judged, asked about and shown as the real tool (BLG-15). */

// Claude Code behind a scripted `query`: it makes the calls given, each through the hook as the real one does, then the tool.
const claude = vi.hoisted(() => ({ calls: [] as Array<{ name: string; input: Record<string, unknown> }>, result: {} as Record<string, unknown>, decisions: [] as unknown[] }));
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
          claude.decisions.push(await hook({ hook_event_name: 'PreToolUse', tool_name: call.name, tool_input: call.input, tool_use_id: id, session_id: 's1', transcript_path: '', cwd: '' } as never, id, { signal: new AbortController().signal }));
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
}

/** A run's input with the search open over made-up servers; `called`: what reached a server. */
function setup(given: Setup = {}) {
  const called: unknown[] = [];
  const connections = new ServerConnections(async (s) => ({
    instructions: `How to use ${s.label}`,
    tools: async () => TOOLS,
    call: async (tool, args) => (called.push([s.account?.name ?? s.name, tool, args]), { content: [{ type: 'text', text: 'made' }] }),
    close: async () => undefined,
    kill: () => undefined,
  }));
  closing.push(() => connections.closeAll());
  const catalog = new CapabilityCatalog({ servers: async () => given.servers ?? [web('linear')], skills: async () => given.skills ?? [], accounts: () => given.accounts ?? [], rules: () => ({ ...NO_RULES, ...given.rules }) }, connections);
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

  it('in the terminal, Claude Code asks about your server’s tool, unless your rules allow it', async () => {
    const answer = async (rules: Partial<PermissionRules>, tool: string, mode = 'default') =>
      (terminalHookAnswer({ hook_event_name: 'PreToolUse', tool_name: CALL_TOOL, tool_input: through(tool), permission_mode: mode }, {}, policy, (await open(mine({ capabilities: setup({ rules }).capabilities }))).judge) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision;
    const linear = 'mcp__linear__list_issues';
    expect(await answer({}, linear)).toBe('ask');
    expect(await answer({ allow: ['mcp__linear'] }, linear)).toBeUndefined();
    expect(await answer({}, linear, 'bypassPermissions')).toBeUndefined();
    expect(await answer({ ask: ['mcp__linear'] }, linear, 'bypassPermissions')).toBe('ask');
    expect(await answer({ deny: ['mcp__linear'] }, linear)).toBe('deny');
    expect(await answer({}, 'mcp__beluga_board__task_list')).toBeUndefined();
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

  it('a rule on the skill holds, and it is judged as Claude Code’s own Skill', async () => {
    const { setup: s } = skill('description: x', 'go');
    const judged = async (rules: Partial<PermissionRules>) => (await open(mine({ capabilities: setup({ skills: [s], rules }).capabilities }))).judge(READ_SKILL_TOOL, { name: 'ship' });
    expect(await judged({ deny: ['Skill(ship)'] })).toHaveProperty('refused');
    expect(await judged({ ask: ['Skill(ship:*)'] })).toEqual({ name: 'Skill', input: { skill: 'ship' }, rule: 'ask' });
    expect(await judged({ deny: ['Skill(other)'] })).toEqual({ name: 'Skill', input: { skill: 'ship' } });
  });
});
