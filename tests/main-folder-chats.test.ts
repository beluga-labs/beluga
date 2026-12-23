import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideTool, isYourRun } from '../src/agent/policy.js';
import { runToolSuites } from '../src/agent/run-tools.js';
import type { AgentBackend, AgentPlace, AgentRunInput, FollowUp, Steer } from '../src/agent/types.js';
import { ViewShelf } from '../src/agent/view-tools.js';
import { AgentHost, type AgentHostDeps } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';
import { type BodyOf, CLAUDE_AGENT } from '../src/protocol.js';
import { waitFor } from './helpers.js';

/** Settings › Agent › Chats in a main folder: "Work freely" lifts the questions-only rule of your own runs there, and of nothing else. */

const ME = 'me';
const FRIEND = 'friend';
const EXT = 'ext:abc123abc123';
const CHAT = 'ws:chat';
const FROM_CHAT = { ref: 'me/ws:other', title: 'Other', agent: CLAUDE_AGENT, chainId: 'c1', hop: 1, messageId: 'm1' };
const FROM_SENTINEL = { ...FROM_CHAT, sentinel: { id: 's1', name: 'Watch' } };

/** What the audit found refused: none changes a file of the project in a way a normal chat may not. */
const COMMANDS = ['git fetch origin', 'gh pr view 12', 'curl -sI https://example.com', 'ls | xargs -n1 echo', 'for f in a b; do echo $f; done', 'echo "a > b"', "grep -n '=>' src/cli.ts", "awk '{print $1}' README.md", 'claude mcp get granola'];

interface Opts {
  readonly freely?: boolean;
  readonly place?: Partial<AgentPlace>;
  readonly deps?: Partial<AgentHostDeps>;
  /** The chat's record, as an earlier Beluga left it. */
  readonly known?: { notYours?: boolean };
}

function setup({ freely = true, place = {}, deps = {}, known = {} }: Opts = {}) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'beluga-main-folder-'));
  const other = mkdtempSync(path.join(os.tmpdir(), 'beluga-main-other-'));
  const runs: AgentRunInput[] = [];
  const agent: AgentBackend = {
    run: async (input) => {
      runs.push(input);
      return 'done';
    },
  };
  const record: { notYours?: boolean } = known;
  const store = new Store(initialState('room', 'auto', { ...(freely ? { mainFolderChats: 'free' as const } : {}) }));
  const host = new AgentHost({
    store,
    selfId: () => ME,
    send: () => true,
    agent: () => agent,
    shares: { locate: () => undefined } as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    workspaces: { noteOwnWord: (_c: string, own: boolean) => void (record.notYours = !own), place: () => ({ cwd, additionalDirectories: [], autoEdit: false, onSession: () => undefined, askOnly: { project: 'app' }, movesFor: [cwd, other], ...place }), refreshWorkspace: async () => undefined, inChannel: () => record, agentIn: () => undefined, manager: { list: [] } } as never,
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
  return { cwd, other, host, store, record, first, ask };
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
    ...(run.place!.keeps ? { keeps: run.place!.keeps } : {}),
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
    // On a factory every member's request has the factory's own id: nobody's run is free there.
    const factory = setup();
    factory.host.attachTurns(() => undefined);
    expect(refused(await factory.ask())).toBe(true);
  });

  it('Work freely never reaches a run made to only read: a read-only thread another run started, a folder tasks take turns in, a plan being made, a plan’s checker, a sentinel’s step or prompt, updating main', async () => {
    expect(refused(await setup({ place: { askOnly: { project: 'app', stays: true } } }).ask())).toBe(true);
    expect(refused(await setup({ place: { askOnly: { project: 'app', shared: true } } }).ask())).toBe(true);
    expect(refused(await setup().ask(ME, { plan: true }))).toBe(true);
    expect(refused(await setup({ deps: { plans: () => ({ tools: {} as never, checker: true, opener: true }) } }).ask())).toBe(true);
    expect(refused(await setup({ deps: { sentinel: () => ({ tools: {} as never, brief: '', inRun: true }) } }).ask())).toBe(true);
    expect(refused(await setup({ deps: { sentinel: () => ({ tools: {} as never, brief: '', inRun: false, readsOnly: true }) } }).ask())).toBe(true);
    expect(refused(await setup().ask(ME, { origin: FROM_SENTINEL }))).toBe(true);
    expect((await setup({ place: { syncMain: { branch: 'main', upstream: 'origin/main' } } }).ask()).place!.askOnly).toBeDefined();
  });

  it('a message that may not work freely never joins a run that does: it waits for a run of its own', async () => {
    const joined: string[] = [];
    const runs: AgentRunInput[] = [];
    // A run held open (its background agents work): it takes steers and follow-ups.
    const agent: AgentBackend = {
      run: (input) => {
        runs.push(input);
        input.onSteer?.(Object.assign((f: FollowUp) => (joined.push(f.prompt), true), { status: () => ({ between: true, lastEventAt: Date.now() }) }) as unknown as Steer);
        input.onFollowUps?.((f) => (joined.push(f.prompt), true));
        return new Promise<string>((_, reject) => input.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      },
    };
    const t = setup({ deps: { agent: () => agent } });
    const send = (requestId: string, more: Partial<BodyOf<'agent_request'>> = {}) => t.host.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt: requestId, viaAgent: false, channel: CHAT, urgent: false, plan: false, ...more });
    void send('mine');
    await waitFor(() => runs.length === 1);
    expect(runs[0]!.place!.askOnly).toBeUndefined();
    await send('sentinel', { origin: FROM_SENTINEL });
    await send('urgent sentinel', { origin: FROM_SENTINEL, urgent: true });
    t.host.runExternal(EXT, CHAT, 'external', { requestId: 'e1' });
    t.host.promote('e1');
    t.host.sendNext('e1');
    expect(joined).toEqual([]);
    expect(runs[0]!.signal.aborted).toBe(false);
    // Yours still does, until you set Questions only.
    await send('mine too');
    expect(joined).toEqual(['mine too']);
    t.store.dispatch({ type: 'prefs', prefs: { mainFolderChats: 'questions' } });
    await send('after');
    expect(joined).toEqual(['mine too']);
  });

  it('what a sentinel’s run sends to another chat stays questions only there', async () => {
    const runs: AgentRunInput[] = [];
    const agent: AgentBackend = { run: async (input) => (runs.push(input), 'done') };
    const t = setup({ deps: { agent: () => agent, sentinel: (channel) => ({ tools: {} as never, brief: '', inRun: channel === 'ws:watch' }) } });
    const send = (requestId: string, channel: string, chainId: string) => t.host.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt: requestId, viaAgent: false, channel, urgent: false, plan: false, origin: { ...FROM_CHAT, chainId, messageId: requestId } });
    await send('step', 'ws:watch', 'c1');
    await send('sent on', CHAT, 'c1');
    await send('from your own chat', CHAT, 'c2');
    await waitFor(() => runs.length === 3);
    expect(runs.map((r) => Boolean(r.place!.askOnly))).toEqual([true, true, false]);
  });

  it('your own read-only thread runs commands and writes outside the project, never a project’s file with its file tools', async () => {
    const t = setup();
    const kept = [t.cwd, t.other];
    const u = setup({ place: { cwd: t.cwd, movesFor: undefined, askOnly: { project: 'app', stays: true, frees: { keeps: kept } } } });
    const run = await u.ask();
    for (const command of COMMANDS) expect(judge(run, 'Bash', { command }), command).toBe('ask');
    for (const file of [path.join(os.tmpdir(), 'note.txt'), path.join(t.cwd, '.beluga', 'scratch', 'report.md')]) expect(judge(run, 'Write', { file_path: file }), file).toBe('ask');
    for (const file of [path.join(t.cwd, 'a.txt'), path.join(t.other, 'a.txt'), path.join(t.cwd, '.beluga', 'scratch', '..', '..', 'a.txt')]) for (const tool of ['Write', 'Edit']) expect(judge(run, tool, { file_path: file }), file).toBe('deny');
    expect(run.continueInWorktree).toBeUndefined();
    // Made to only read by another person's or agent's run, or with the default: refused as before.
    expect(refused(await setup({ freely: false, place: { askOnly: { project: 'app', stays: true, frees: { keeps: kept } } } }).ask())).toBe(true);
  });

  it('a run knows whether what it starts is your own word: not after a sentinel’s prompt, nor in what Beluga sends on from it, until you write', async () => {
    const said: boolean[] = [];
    const runs: AgentRunInput[] = [];
    let yours: () => boolean = () => false;
    const agent: AgentBackend = { run: async (input) => (runs.push(input), said.push(yours()), 'done') };
    const t = setup({ deps: { agent: () => agent, threads: (_channel, own) => ((yours = own), {} as never) } });
    const send = async (requestId: string, more: Partial<BodyOf<'agent_request'>> = {}) => {
      const n = runs.length;
      await t.host.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt: requestId, viaAgent: false, channel: CHAT, urgent: false, plan: false, ...more });
      await waitFor(() => runs.length === n + 1 && !t.host.runningIn(CHAT));
    };
    await send('yours');
    await send('a plan', { plan: true });
    await send('sentinel', { origin: FROM_SENTINEL });
    await send('a thread’s result');
    t.host.markYours('typed');
    await send('typed');
    t.host.markNotYours('from a guarded run');
    await send('from a guarded run');
    expect(said).toEqual([true, false, false, false, true, false]);
    expect(runs.map((r) => !r.place!.askOnly)).toEqual(said);
    // What the prompted run sent to another chat, with its chain.
    await t.host.onAgentRequest(ME, { kind: 'agent_request', requestId: 'on', prompt: 'on', viaAgent: false, channel: 'ws:next', urgent: false, plan: false, origin: { ...FROM_CHAT, messageId: 'on' } });
    await waitFor(() => runs.length === 7);
    expect(runs[6]!.place!.askOnly).toBeDefined();
    // After a restart, what Beluga sends on there is still what the last run was.
    const { record } = t;
    expect(record.notYours).toBe(true);
    expect(refused(await setup({ known: record }).ask())).toBe(true);
  });

  it('what a plan being made sends to another chat, and a job from another device, stay questions only', async () => {
    const runs: AgentRunInput[] = [];
    const agent: AgentBackend = { run: async (input) => (runs.push(input), 'done') };
    const t = setup({ deps: { agent: () => agent } });
    const send = (requestId: string, channel: string, chainId: string, plan = false) => t.host.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt: requestId, viaAgent: false, channel, urgent: false, plan, origin: { ...FROM_CHAT, chainId, messageId: requestId } });
    await send('plan', 'ws:planning', 'p1', true);
    await send('sent on', CHAT, 'p1');
    await send('job', 'ws:job', 'device:other:r1');
    await waitFor(() => runs.length === 3);
    expect(runs.every((r) => r.place!.askOnly)).toBe(true);
  });
});
