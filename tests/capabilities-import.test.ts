import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LoadFile } from '../src/capabilities/adapters/load-file.js';
import { UseFile } from '../src/capabilities/adapters/use-file.js';
import { readsZstd } from '../src/capabilities/adapters/line-file.js';
import { SkillBook } from '../src/capabilities/domain/skill-book.js';
import { TranscriptImporter } from '../src/capabilities/importer.js';
import { CapabilityRecorder } from '../src/capabilities/recorder.js';

/** Past Claude and Codex conversations into the record of used capabilities (BLG-2). Shapes as Claude Code and codex-cli 0.175 write them. */

const SECRET = 'hunter2';
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const ts = (s: number): string => new Date(T0 + s * 1000).toISOString();
const lines = (...rows: object[]): string => rows.map((r) => `${JSON.stringify(r)}\n`).join('');

const call = (id: string, name: string, s: number, input: object = { q: SECRET }) => ({ type: 'assistant', cwd: '/work/app/wt', timestamp: ts(s), message: { role: 'assistant', content: [{ type: 'text', text: SECRET }, { type: 'tool_use', id, name, input }] } });
const result = (id: string, s: number, over: object = {}) => ({ type: 'user', cwd: '/work/app/wt', timestamp: ts(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'abcde' }], ...over }] } });
const typed = (content: string, s: number) => ({ type: 'user', cwd: '/work/app/wt', timestamp: ts(s), message: { role: 'user', content } });

const meta = { timestamp: ts(0), type: 'session_meta', payload: { id: 'th', cwd: '/work/app' } };
const turn = { timestamp: ts(1), type: 'turn_context', payload: { turn_id: 'turn-1', cwd: '/work/app' } };
const item = (s: number, payload: object) => ({ timestamp: ts(s), type: 'response_item', payload });
const fnCall = (id: string, s: number) => item(s, { type: 'function_call', name: 'query_docs', namespace: 'mcp__context7__', arguments: SECRET, call_id: id });
const mcpEnd = (id: string, s: number, over: object = {}) => ({ timestamp: ts(s), type: 'event_msg', payload: { type: 'mcp_tool_call_end', call_id: id, turn_id: 'turn-1', invocation: { server: 'context7', tool: 'query-docs', arguments: { q: SECRET } }, duration: { secs: 1, nanos: 500_000_000 }, result: { Ok: { content: [{ type: 'text', text: 'abc' }] } }, ...over } });

let home: string;
const at = (...parts: string[]): string => path.join(home, ...parts);
const put = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const claudeFile = (): string => at('claude', 'projects', '-work-app', 's1.jsonl');
const codexFile = (): string => at('codex', 'sessions', '2026', '12', '01', 'rollout-2026-12-01T10-00-00-th.jsonl');

/** Beluga after a start: the record and the importer, from the files it kept. */
const start = () => {
  const log = new UseFile({ file: at('beluga', 'uses.jsonl') });
  const projectOf = (cwd: string) => (cwd.startsWith('/work/app') ? '/work/app' : undefined);
  const skills = new SkillBook({ realOf: () => undefined, projectOf, scan: async () => [] });
  const deps = { log, servers: () => ['context7'], skills, projectOf };
  const loads = new LoadFile(at('beluga', 'loads.json'));
  const importer = new TranscriptImporter({ ...deps, loads, claudeHome: at('claude'), codexHome: at('codex'), stateFile: at('beluga', 'import.json') });
  const counts = (): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const u of log.all()) out[`${u.runtime} ${u.capability}`] = (out[`${u.runtime} ${u.capability}`] ?? 0) + 1;
    return out;
  };
  return { log, loads, importer, recorder: new CapabilityRecorder(deps), counts };
};

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'beluga-import-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('importing past conversations', () => {
  it('counts each call, skill and sub-agent’s call once, and a second import changes nothing', async () => {
    const main = lines(
      call('toolu_1', 'mcp__context7__query-docs', 1),
      result('toolu_1', 3),
      call('toolu_2', 'Bash', 4, { command: 'ls' }),
      result('toolu_2', 5),
      call('toolu_3', 'Skill', 6, { skill: 'loop-do', args: SECRET }),
      result('toolu_3', 7, { is_error: true }),
      typed('<command-message>pr-review</command-message>\n<command-name>/pr-review</command-name>\n<command-args>hunter2</command-args>', 8),
      typed('<command-name>/clear</command-name>\n<command-message>clear</command-message>', 9),
      typed('What does <command-name>/nope</command-name> do?', 10),
    );
    put(claudeFile(), main);
    // Continued in another file: its lines are copied there.
    put(at('claude', 'projects', '-work-app', 's2.jsonl'), main);
    put(at('claude', 'projects', '-work-app', 's1', 'subagents', 'agent-a.jsonl'), lines(call('toolu_4', 'mcp__beluga_board__task_get', 11), result('toolu_4', 12)));
    put(
      codexFile(),
      lines(
        meta,
        turn,
        item(2, { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<skill>\n<name>loop-do</name>\n<path>/x/SKILL.md</path>\n${SECRET}\n</skill>` }] }),
        fnCall('call_1', 3),
        mcpEnd('call_1', 6),
        item(6, { type: 'function_call_output', call_id: 'call_1', output: 'Wall time: 1.5s\nabc' }),
        mcpEnd('call_2', 7, { result: { Err: 'no such tool' } }),
        { timestamp: ts(8), type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-1', item: { type: 'McpToolCall', id: 'call_3', server: 'context7', tool: 'query-docs', arguments: {}, status: 'completed', result: { content: [] } } } },
        item(9, { type: 'function_call', name: 'exec_command', arguments: '{}', call_id: 'call_4' }),
      ),
    );
    const expected = { 'claude mcp:context7/query_docs': 1, 'claude skill:loop_do': 1, 'claude skill:pr_review': 1, 'claude beluga:beluga_board/task_get': 1, 'codex mcp:context7/query_docs': 3, 'codex skill:loop_do': 1 };

    const first = start();
    await first.importer.run();
    expect(first.counts()).toEqual(expected);
    expect(first.log.get('toolu_1')).toMatchObject({ at: T0 + 1000, ms: 2000, size: 5, project: '/work/app', ended: true });
    expect(first.log.get('toolu_3')).toMatchObject({ error: true });
    expect(first.log.get('call_1')).toMatchObject({ at: T0 + 4500, ms: 1500, size: 3, server: 'context7', name: 'query-docs' });
    expect(first.log.get('call_2')).toMatchObject({ error: true });
    expect(JSON.stringify(first.log.all())).not.toContain(SECRET);

    await first.importer.run();
    expect(first.counts()).toEqual(expected);
    const again = start();
    await again.importer.run();
    expect(again.counts()).toEqual(expected);
    // How far it read is gone: everything is read again, and still counts once.
    rmSync(at('beluga', 'import.json'));
    const afresh = start();
    await afresh.importer.run();
    expect(afresh.counts()).toEqual(expected);
  });

  it('counts a call the live record has once, and never one it left out as a friend’s', async () => {
    put(claudeFile(), lines(call('toolu_1', 'mcp__context7__query-docs', 1), result('toolu_1', 3), call('toolu_2', 'mcp__context7__query-docs', 4), result('toolu_2', 5)));
    put(codexFile(), lines(meta, turn, item(2, { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<skill>\n<name>loop-do</name>\n</skill>' }] })));
    const t = start();
    const step = { kind: 'tool' as const, tool: 'mcp__context7__query-docs', title: '', status: 'done' as const, startedAt: T0 + 900, durationMs: 2100, output: 'abcde' };
    t.recorder.step({ own: true, runtime: 'claude', id: 'r1' }, { ...step, id: 'toolu_1' });
    t.recorder.step({ own: false, runtime: 'claude', id: 'r2' }, { ...step, id: 'toolu_2' });
    t.recorder.skill({ own: true, runtime: 'codex', id: 'r3' }, { name: 'loop-do', turn: 'turn-1' });
    await t.importer.run();
    expect(t.counts()).toEqual({ 'claude mcp:context7/query_docs': 1, 'codex skill:loop_do': 1 });
    expect(t.log.get('toolu_1')?.ms).toBe(2100);
  });

  it('skips a broken line, leaves a half-written one for later, and then reads only what was added', async () => {
    const ok = lines(call('toolu_1', 'mcp__context7__query-docs', 1));
    const next = lines(result('toolu_1', 3));
    put(claudeFile(), `{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__context7__x"\n${ok}${next.slice(0, 40)}`);
    const t = start();
    await t.importer.run();
    expect(t.log.all()).toEqual([expect.not.objectContaining({ ended: true })]);

    // Beluga starts again, and the line is whole.
    appendFileSync(claudeFile(), next.slice(40) + lines(call('toolu_5', 'mcp__context7__query-docs', 9), result('toolu_5', 10)));
    const back = start();
    await back.importer.run();
    expect(back.log.get('toolu_1')).toMatchObject({ ms: 2000, ended: true });
    expect(back.counts()).toEqual({ 'claude mcp:context7/query_docs': 2 });
  });

  it('opens only the files that changed', async () => {
    put(claudeFile(), lines(call('toolu_1', 'mcp__context7__query-docs', 1), result('toolu_1', 3)));
    put(codexFile(), lines(meta, turn, mcpEnd('call_1', 6)));
    const t = start();
    const read: string[] = [];
    const watch = (t.importer as unknown as { state: { set(name: string, s: object): void } }).state;
    const set = watch.set.bind(watch);
    watch.set = (name, s) => (read.push(path.basename(name)), set(name, s));
    await t.importer.run();
    expect(read).toHaveLength(2);
    appendFileSync(codexFile(), lines(mcpEnd('call_2', 9)));
    read.length = 0;
    await t.importer.run();
    expect(read).toEqual([path.basename(codexFile())]);
    expect(t.log.get('call_2')).toMatchObject({ project: '/work/app' });
  });

  it('goes on after a stop in the middle', async () => {
    put(claudeFile(), lines(call('toolu_1', 'mcp__context7__query-docs', 1), result('toolu_1', 3)));
    put(codexFile(), lines(meta, turn, mcpEnd('call_1', 6)));
    const t = start();
    const going = t.importer.run();
    t.importer.stop();
    await going;
    const back = start();
    expect(back.importer.importing).toBe(true);
    await back.importer.run();
    expect(back.importer.importing).toBe(false);
    expect(back.counts()).toEqual({ 'claude mcp:context7/query_docs': 1, 'codex mcp:context7/query_docs': 1 });
  });

  it.skipIf(!readsZstd)('reads a Codex conversation that was compressed, from where it was read before', async () => {
    put(codexFile(), lines(meta, turn, mcpEnd('call_1', 6)));
    const t = start();
    await t.importer.run();
    appendFileSync(codexFile(), lines(mcpEnd('call_2', 9)));
    const whole = `${codexFile()}.zst`;
    renameSync(codexFile(), whole);
    const plain = lines(meta, turn, mcpEnd('call_1', 6), mcpEnd('call_2', 9));
    writeFileSync(whole, zlib.zstdCompressSync(plain));
    await t.importer.run();
    expect(t.counts()).toEqual({ 'codex mcp:context7/query_docs': 2 });
    // Only compressed, from the start.
    rmSync(at('beluga'), { recursive: true });
    const fresh = start();
    await fresh.importer.run();
    expect(fresh.counts()).toEqual({ 'codex mcp:context7/query_docs': 2 });
  });
});
