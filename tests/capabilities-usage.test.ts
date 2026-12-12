import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acpDialect } from '../src/agent/runtime/acp/dialect.js';
import { CodexEvents } from '../src/agent/runtime/codex/events.js';
import { OpenCodeEvents } from '../src/agent/runtime/opencode/events.js';
import { StepRecorder } from '../src/agent/step-recorder.js';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { UseFile } from '../src/capabilities/adapters/use-file.js';
import { capabilityOf } from '../src/capabilities/domain/capability.js';
import type { CapabilityUse } from '../src/capabilities/domain/use.js';
import type { UseRun } from '../src/capabilities/ports/run-uses.js';
import { CapabilityRecorder } from '../src/capabilities/recorder.js';
import { AgentHost } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';
import type { StepRecord } from '../src/shared/steps.js';
import { waitFor } from './helpers.js';

/** The local record of which capability ran (BLG-1): one id for every agent, one line per call, only your own runs, no words. */

const SECRET = 'the prompt said hunter2';
const run = (over: Partial<UseRun> = {}): UseRun => ({ own: true, runtime: 'claude', id: 'r1', cwd: '/work/app/wt', ...over });
const recorderOn = (log: UseFile, servers: readonly string[] = ['context7', 'my__notes']) => new CapabilityRecorder({ log, servers: () => servers, skills: { nameOf: () => undefined }, projectOf: (cwd) => (cwd.startsWith('/work/app') ? '/work/app' : undefined), now: () => 5_000 });
const memory = () => {
  const log = new UseFile({ file: null });
  return { log, recorder: recorderOn(log) };
};

const dirs: string[] = [];
const tempFile = (): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-uses-'));
  dirs.push(dir);
  return path.join(dir, 'home', 'uses.jsonl');
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** One call of context7's query-docs, as each runtime reports it. */
const claudeSteps = (onStep: (r: StepRecord) => void): void => {
  let now = 1_000;
  const rec = new StepRecorder({ emit: onStep, now: () => now });
  rec.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'mcp__context7__query-docs', input: { q: SECRET } }] } });
  rec.observe({ type: 'tool_progress', tool_use_id: 'toolu_1', elapsed_time_seconds: 1 });
  rec.observe({ type: 'tool_progress', tool_use_id: 'toolu_1', elapsed_time_seconds: 2 });
  now = 3_500;
  rec.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: SECRET }] } });
};
const codexSteps = (onStep: (r: StepRecord) => void): void => {
  const ev = new CodexEvents('/work/app/wt', { onEvent: () => undefined, onStep });
  const item = { type: 'mcpToolCall', id: 'call_1', server: 'context7', tool: 'query-docs', status: 'inProgress', arguments: { q: SECRET }, result: null, error: null };
  ev.handle('item/started', { item });
  ev.handle('item/completed', { item: { ...item, status: 'failed', error: { message: SECRET } } });
};
const acpSteps = (onStep: (r: StepRecord) => void): void => {
  const sink = { onEvent: () => undefined, onStep };
  const ev = new OpenCodeEvents('/work/app/wt', sink, { dialect: acpDialect(new Set(['mcp__beluga__send_chat'])) });
  ev.beginTurn(sink);
  ev.handle({ sessionUpdate: 'tool_call', toolCallId: '1', title: 'context7_query-docs', kind: 'other', status: 'in_progress', rawInput: { q: SECRET } } as never);
  ev.handle({ sessionUpdate: 'tool_call_update', toolCallId: '1', status: 'in_progress' } as never);
  ev.handle({ sessionUpdate: 'tool_call_update', toolCallId: '1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: SECRET } }] } as never);
  ev.endTurn();
};

describe('a capability', () => {
  it('has one id whatever agent names it, and the server keeps its underscores', () => {
    const { log, recorder } = memory();
    claudeSteps((s) => recorder.step(run(), s));
    codexSteps((s) => recorder.step(run({ runtime: 'codex', id: 'r2' }), s));
    acpSteps((s) => recorder.step(run({ runtime: 'cursor', id: 'r3' }), s));
    expect(log.all().map((u) => [u.runtime, u.capability])).toEqual([
      ['claude', 'mcp:context7/query_docs'],
      ['codex', 'mcp:context7/query_docs'],
      ['cursor', 'mcp:context7/query_docs'],
    ]);
    expect(capabilityOf('mcp__my__notes__add', {}, ['my__notes', 'my'])).toMatchObject({ server: 'my__notes', name: 'add' });
    expect(capabilityOf('mcp__beluga_board__task_get', {})).toMatchObject({ kind: 'beluga', server: 'beluga_board', name: 'task_get' });
    expect(capabilityOf('Skill', { skill: 'loop-do', args: SECRET })).toEqual({ id: 'skill:loop_do', kind: 'skill', name: 'loop-do' });
  });

  it('is the same server by its own name and as Claude Code writes it in a tool’s', () => {
    // Names and tools as Claude Code 2.1.345 lists them.
    const named = { 'claude.ai Acme (prod)': 'claude_ai_Acme_prod', 'Acme (prod)': 'Acme__prod_', 'a.b': 'a_b', 'my  server': 'my__server', 'claude.ai  Two  Sp': 'claude_ai_Two_Sp', 'plugin:foo:bar': 'plugin_foo_bar' };
    for (const [server, inTool] of Object.entries(named)) {
      const called = capabilityOf(`mcp__${inTool}__list`, {}, [server]);
      expect(called).toMatchObject({ name: 'list', id: capabilityOf('ReadMcpResourceTool', { server })!.id.replace('#resources', '/list') });
    }
    // Claude Code's account connectors are in none of the settings read here.
    expect(capabilityOf('mcp__claude_ai_Acme_prod__list', {}, [])!.id).toBe(capabilityOf('mcp__claude_ai_Acme_prod__list', {}, ['claude.ai Acme (prod)'])!.id);
  });

  it('is never an agent’s own tool, nor a title an ACP agent made of words', () => {
    expect(capabilityOf('Bash', { command: 'ls' })).toBeUndefined();
    expect(capabilityOf('mcp__acp__Look_up_the_prompt_said_hunter2', {}, ['context7'])).toBeUndefined();
    expect(capabilityOf('Skill', { skill: 'say hello, bob' })).toBeUndefined();
  });
});

describe('the record of a call', () => {
  it('says what, where, when, how long, how much and whether it failed, once, and none of the words', () => {
    const { log, recorder } = memory();
    claudeSteps((s) => recorder.step(run(), s));
    expect(log.all()).toEqual([{ call: 'toolu_1', capability: 'mcp:context7/query_docs', kind: 'mcp', server: 'context7', name: 'query-docs', runtime: 'claude', project: '/work/app', at: 1_000, ms: 2_500, size: SECRET.length, ended: true }]);
    codexSteps((s) => recorder.step(run({ runtime: 'codex' }), s));
    expect(log.get('call_1')).toMatchObject({ error: true, size: SECRET.length });
    expect(JSON.stringify(log.all())).not.toContain('hunter2');
  });

  it('has the whole size of a result that was cut to fit', () => {
    const { log, recorder } = memory();
    const rec = new StepRecorder({ emit: (s) => recorder.step(run(), s) });
    rec.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_big', name: 'mcp__context7__query-docs', input: {} }] } });
    rec.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_big', content: 'x'.repeat(100_000) }] } });
    expect(log.get('toolu_big')?.size).toBe(100_000);
  });

  it('keeps two ACP runs apart when both number their calls from 1', () => {
    const { log, recorder } = memory();
    for (const id of ['r1', 'r2']) acpSteps((s) => recorder.step(run({ runtime: 'cursor', id }), s));
    expect(log.all()).toHaveLength(2);
  });

  it('has a server’s resource that was read, in Claude and in Codex, and not one that was only listed', () => {
    const { log, recorder } = memory();
    const step = (id: string, tool: string, input: Record<string, unknown>): StepRecord => ({ id, kind: 'tool', tool, title: '', input, status: 'done', startedAt: 1, durationMs: 1, output: 'x' });
    recorder.step(run(), step('toolu_r', 'ReadMcpResourceTool', { server: 'docs', uri: `file://${SECRET}` }));
    recorder.step(run({ runtime: 'codex' }), step('call_r', 'mcp__docs__read_mcp_resource', { server: 'docs', uri: 'x' }));
    recorder.step(run({ runtime: 'codex' }), step('call_l', 'mcp__codex__list_mcp_resources', {}));
    expect(log.all().map((u) => [u.call, u.capability])).toEqual([['toolu_r', 'mcp:docs#resources'], ['call_r', 'mcp:docs#resources']]);
    expect(JSON.stringify(log.all())).not.toContain('hunter2');
  });

  it('counts a skill that went in with a Codex message, once per turn', () => {
    const { log, recorder } = memory();
    recorder.skill(run({ runtime: 'codex' }), { name: 'loop-do', turn: 'turn-1' });
    recorder.skill(run({ runtime: 'codex' }), { name: 'loop-do', turn: 'turn-1' });
    expect(log.all()).toEqual([{ call: 'skill:turn-1:loop-do', capability: 'skill:loop_do', kind: 'skill', name: 'loop-do', runtime: 'codex', project: '/work/app', at: 5_000, ended: true }]);
  });
});

/** A host whose pretend agent makes one Claude call in each run; `ran`: the calls it made, whoever asked. */
function host(log: UseFile) {
  const ran: string[] = [];
  const agent: AgentBackend = {
    async run(input: AgentRunInput) {
      const id = `toolu_${ran.length}`;
      claudeSteps((s) => input.onStep?.({ ...s, id }));
      ran.push(id);
      return 'ok';
    },
  };
  const recorder = recorderOn(log);
  const h = new AgentHost({
    store: new Store(initialState('room', 'auto')),
    selfId: () => 'me',
    send: (() => true) as never,
    agent: () => agent,
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
    capabilityUses: () => recorder,
  });
  h.setExternalAgents(() => ({ name: 'GrokBot', level: 'full' }) as never);
  const ask = async (from: string, requestId: string, over: object = {}): Promise<void> => {
    const before = ran.length;
    await h.onAgentRequest(from, { kind: 'agent_request', requestId, prompt: 'hi', viaAgent: false, channel: 'room', urgent: false, plan: false, ...over });
    await waitFor(() => ran.length > before);
  };
  return { ask, ran };
}

describe('whose runs count', () => {
  it('yours do; a friend’s and an external agent’s never do, not even from their transcript later', async () => {
    const { log } = memory();
    const { ask, ran } = host(log);
    await ask('me', 'r1');
    await ask('bob', 'r2');
    await ask('me', 'r3', { via: { creationSource: 'mcp', id: 'grok', name: 'GrokBot' } });
    expect(ran).toEqual(['toolu_0', 'toolu_1', 'toolu_2']);
    expect(log.all().map((u) => u.call)).toEqual(['toolu_0']);
    const mine = log.get('toolu_0')!;
    expect(ran.map((call) => log.put({ ...mine, call }))).toEqual([false, false, false]);
  });
});

describe('the file', () => {
  const use = (call: string, at: number, over: Partial<CapabilityUse> = {}): CapabilityUse => ({ call, capability: 'mcp:a/b', kind: 'mcp', server: 'a', name: 'b', runtime: 'claude', at, ended: true, ...over });

  it.skipIf(process.platform === 'win32')('is readable only by you, also when it was not', () => {
    const file = tempFile();
    const log = new UseFile({ file });
    log.put(use('1', 1));
    log.flush();
    expect(statSync(file).mode & 0o777).toBe(0o600);
    writeFileSync(`${file}2`, '', { mode: 0o644 });
    void new UseFile({ file: `${file}2` });
    expect(statSync(`${file}2`).mode & 0o777).toBe(0o600);
  });

  it('comes back after a restart with one use per call, an unfinished one with its end', () => {
    const file = tempFile();
    const log = new UseFile({ file });
    log.put(use('1', 1, { ended: undefined }));
    log.flush();
    log.put(use('1', 1, { ms: 9 }));
    log.put(use('1', 1, { ms: 10 }));
    log.leaveOut('2');
    log.flush();
    const again = new UseFile({ file });
    expect(again.all()).toEqual([use('1', 1, { ms: 9 })]);
    expect(again.put(use('2', 2))).toBe(false);
  });

  it('keeps nothing a caller adds to a use', () => {
    const file = tempFile();
    const log = new UseFile({ file });
    expect(log.put({ ...use('1', 1), input: SECRET } as CapabilityUse)).toBe(false);
    expect(log.all()).toEqual([]);
  });

  it('stays under its limit by dropping the oldest, which do not come back', () => {
    const file = tempFile();
    const log = new UseFile({ file, maxBytes: 4_000 });
    for (let i = 1; i <= 200; i++) {
      log.put(use(`c${i}`, i));
      log.flush();
    }
    expect(statSync(file).size).toBeLessThanOrEqual(4_000);
    const again = new UseFile({ file, maxBytes: 4_000 });
    expect(again.get('c200')).toBeDefined();
    expect(again.get('c1')).toBeUndefined();
    expect(again.put(use('c1', 1))).toBe(false);
  });

  it('that can’t be written, or was cut mid-line, stops nothing', () => {
    const file = tempFile();
    mkdirSync(file, { recursive: true }); // a folder where the file goes
    const log = new UseFile({ file });
    expect(() => (claudeSteps((s) => recorderOn(log).step(run(), s)), log.flush())).not.toThrow();
    expect(log.all()).toHaveLength(1);

    const cut = tempFile();
    mkdirSync(path.dirname(cut), { recursive: true });
    writeFileSync(cut, `${JSON.stringify(use('1', 1))}\n{"call":"2","capab`);
    const back = new UseFile({ file: cut });
    back.put(use('3', 3));
    back.flush();
    expect(new UseFile({ file: cut }).all().map((u) => u.call)).toEqual(['1', '3']);
  });
});
