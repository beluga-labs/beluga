import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideTool, isYourRun } from '../src/agent/policy.js';
import { runToolSuites } from '../src/agent/run-tools.js';
import type { AgentBackend, AgentPlace, AgentRunInput } from '../src/agent/types.js';
import { ViewShelf } from '../src/agent/view-tools.js';
import { AgentHost, type AgentHostDeps } from '../src/core/agent-host.js';
import { runAsAsker } from '../src/core/client-context.js';
import { Store, initialState } from '../src/core/store.js';
import type { BodyOf } from '../src/protocol.js';
import { waitFor } from './helpers.js';

/** Settings › Agent › Chats in a main folder: "Work freely" lifts the questions-only rule of your own runs there, and of nothing else. */

const ME = 'me';
const FRIEND = 'friend';
const EXT = 'ext:abc123abc123';
const CHAT = 'ws:chat';

/** What the audit found refused: none changes a file of the project in a way a normal chat may not. */
const COMMANDS = ['git fetch origin', 'gh pr view 12', 'curl -sI https://example.com', 'ls | xargs -n1 echo', 'for f in a b; do echo $f; done', 'echo "a > b"', 'claude mcp get granola'];

interface Opts {
  readonly freely?: boolean;
  readonly place?: Partial<AgentPlace>;
  readonly deps?: Partial<AgentHostDeps>;
}

function setup({ freely = true, place = {}, deps = {} }: Opts = {}) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'beluga-main-folder-'));
  const other = mkdtempSync(path.join(os.tmpdir(), 'beluga-main-other-'));
  const runs: AgentRunInput[] = [];
  const agent: AgentBackend = {
    run: async (input) => {
      runs.push(input);
      return 'done';
    },
  };
  const host = new AgentHost({
    store: new Store(initialState('room', 'auto', { ...(freely ? { mainFolderChats: 'free' as const } : {}) })),
    selfId: () => ME,
    send: () => true,
    agent: () => agent,
    shares: { locate: () => undefined } as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    workspaces: { place: () => ({ cwd, additionalDirectories: [], autoEdit: false, onSession: () => undefined, askOnly: { project: 'app' }, movesFor: [cwd, other], ...place }), refreshWorkspace: async () => undefined, inChannel: () => undefined, agentIn: () => undefined, manager: { list: [] } } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
    ...deps,
  });
  host.setExternalAgents((r) => (r === EXT ? { name: 'GrokBot', level: 'full' } : undefined));
  const first = async (): Promise<AgentRunInput> => {
    await waitFor(() => runs.length === 1);
    return runs[0]!;
  };
  const ask = async (from = ME, more: Partial<BodyOf<'agent_request'>> = {}): Promise<AgentRunInput> => {
    void host.onAgentRequest(from, { kind: 'agent_request', requestId: 'r1', prompt: 'hello', viaAgent: false, channel: CHAT, urgent: false, plan: false, ...more });
    return first();
  };
  return { cwd, other, host, first, ask };
}

/** A step of that run, judged as every runner judges it (the policy they make from its place). */
const judge = (run: AgentRunInput, tool: string, input: Record<string, unknown>) =>
  decideTool(tool, input, {
    cwd: run.place!.cwd,
    roots: [run.place!.cwd],
    autoEdit: run.place!.autoEdit,
    scope: run.scope,
    guest: run.guest,
    dotenv: Boolean(run.canUseSecret) && !run.guest,
    yourRun: isYourRun(run),
    askOnly: Boolean(run.place!.askOnly),
    ...(run.place!.movesFor ? { movesFor: run.place!.movesFor } : {}),
  });

const refused = (run: AgentRunInput): boolean => COMMANDS.every((command) => judge(run, 'Bash', { command }) === 'deny') && judge(run, 'Write', { file_path: path.join(run.place!.cwd, 'a.txt') }) === 'deny';

describe('chats in a main folder', () => {
  it('Work freely: your own run’s commands, writes and views are judged as in any chat, secrets and other projects still guarded', async () => {
    const t = setup();
    const run = await t.ask();
    for (const command of COMMANDS) expect(judge(run, 'Bash', { command }), command).toBe('ask');
    for (const file of [path.join(t.cwd, 'a.txt'), path.join(os.tmpdir(), 'note.txt')]) expect(judge(run, 'Write', { file_path: file }), file).toBe('ask');
    expect(judge(run, 'mcp__beluga_view__show', { view: { type: 'table', source: { kind: 'command', command: 'git fetch origin' } } })).toBe('ask');
    expect(judge(run, 'Read', { file_path: path.join(t.cwd, '.env') })).toBe('secret');
    expect(judge(run, 'Write', { file_path: path.join(os.homedir(), '.beluga', 'settings.json') })).toBe('deny');
    expect(judge(run, 'Write', { file_path: path.join(t.other, 'a.txt') })).toBe('deny');
    // It can still take its work to a worktree.
    expect(runToolSuites(run, {} as never, new ViewShelf(), t.cwd).beluga!.tools.map((x) => x.name)).toContain('work_in_project');
  });

  it('Questions only, the default: your own run is refused', async () => {
    expect(refused(await setup({ freely: false }).ask())).toBe(true);
  });

  it('Work freely never reaches a friend’s, a guest’s, an external agent’s or a factory member’s run', async () => {
    expect(refused(await setup().ask(FRIEND))).toBe(true);
    expect(refused(await setup({ deps: { isGuest: () => true } }).ask(FRIEND))).toBe(true);
    const ext = setup();
    ext.host.runExternal(EXT, CHAT, 'hello');
    expect(refused(await ext.first())).toBe(true);
    // On a factory every member's message has the factory's own id: the member is told by who asked.
    const factory = setup();
    runAsAsker({ kind: 'member', id: 'bob', name: 'Bob' } as never, () => factory.host.markYours('r1'));
    expect(refused(await factory.ask())).toBe(true);
  });

  it('Work freely never reaches a run made to only read: a read-only thread, a plan being made, a plan’s checker, a sentinel’s step or prompt, updating main', async () => {
    expect(refused(await setup({ place: { askOnly: { project: 'app', stays: true } } }).ask())).toBe(true);
    expect(refused(await setup().ask(ME, { plan: true }))).toBe(true);
    expect(refused(await setup({ deps: { plans: () => ({ tools: {} as never, checker: true, opener: true }) } }).ask())).toBe(true);
    expect(refused(await setup({ deps: { sentinel: () => ({ tools: {} as never, brief: '', inRun: true }) } }).ask())).toBe(true);
    expect(refused(await setup({ deps: { sentinel: () => ({ tools: {} as never, brief: '', inRun: false, readsOnly: true }) } }).ask())).toBe(true);
    const origin = { ref: 'me/sentinel:s1', title: 'Watch', agent: { runtime: 'claude', label: 'Sentinel' }, chainId: 'c1', hop: 1, messageId: 'm1', sentinel: { id: 's1', name: 'Watch' } };
    expect(refused(await setup().ask(ME, { origin } as never))).toBe(true);
    expect((await setup({ place: { syncMain: { branch: 'main', upstream: 'origin/main' } } }).ask()).place!.askOnly).toBeDefined();
  });
});
