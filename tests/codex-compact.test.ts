import { describe, expect, it } from 'vitest';
import { createCodexBackend, isCompact } from '../src/agent/runtime/codex/runner.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { FakeCodex } from './fake-codex.js';
import { room } from './runtime-conformance.js';

const cwd = process.cwd();

function input(prompt: string): AgentRunInput & { events: Array<[string, string]> } {
  const events: Array<[string, string]> = [];
  return { prompt, requesterName: 'kay', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal, onEvent: (k, t) => void events.push([k, t]), onFileTouched: () => undefined, canUseTool: async () => true, events };
}

const backend = (codex: FakeCodex) => createCodexBackend({ cwd, autoEdit: true, additionalDirectories: [], bridge: room, connect: codex.connect });
const compacts = (events: Array<[string, string]>) => events.filter(([k]) => k === 'compact').map(([, t]) => JSON.parse(t) as Record<string, unknown>);

describe('compacting a Codex conversation', () => {
  it('/compact is recognised only as the whole leading command', () => {
    expect(isCompact('/compact')).toBe(true);
    expect(isCompact('  /compact keep the API notes')).toBe(true);
    expect(isCompact('/compactor')).toBe(false);
    expect(isCompact('please /compact')).toBe(false);
  });

  it('a thread is told when to compact by itself, on its start and when it is opened again', async () => {
    const codex = new FakeCodex();
    const b = backend(codex);
    const limitOf = (method: string): unknown => (codex.sent(method).at(-1)?.config as Record<string, unknown>).model_auto_compact_token_limit;
    // Its window isn't known yet: the token limit alone.
    await b.run({ ...input('hello'), autoCompactAt: 80, autoCompactTokens: 300_000 });
    expect(limitOf('thread/start')).toBe(300_000);
    await b.run({ ...input('again'), autoCompactAt: 80, autoCompactTokens: 300_000, windowSeen: () => 272_000 });
    expect(limitOf('thread/resume')).toBe(217_600);
    // Your own lower one in Codex's config stays; with auto-compact off Beluga says nothing.
    codex.config = { model_auto_compact_token_limit: 150_000 };
    await b.run({ ...input('again'), autoCompactAt: 80, windowSeen: () => 272_000 });
    expect(limitOf('thread/resume')).toBe(150_000);
    await b.run(input('again'));
    expect(limitOf('thread/resume')).toBeUndefined();
    // A config that can't be read may hold a lower one: Codex keeps its own.
    Object.defineProperty(codex, 'config', { get: () => { throw new Error('unreadable'); } });
    await b.run({ ...input('again'), autoCompactAt: 80, autoCompactTokens: 300_000 });
    expect(limitOf('thread/resume')).toBeUndefined();
  });

  it('/compact runs thread/compact/start on the conversation’s thread, and ends with the divider', async () => {
    const codex = new FakeCodex();
    const b = backend(codex);
    await b.run(input('hello'));
    const thread = codex.sent('thread/start')[0];
    expect(thread).toBeDefined();
    const run = input('/compact keep the API notes');
    expect(await b.run(run)).toBe('');
    const asked = codex.sent('thread/compact/start');
    expect(asked).toHaveLength(1);
    // The thread the first run opened, resumed: never a turn of words.
    expect(codex.sent('thread/resume').at(-1)?.threadId).toBe(asked[0]!.threadId);
    expect(codex.sent('turn/start')).toHaveLength(1);
    // One divider (its item and the deprecated notice are the same compaction), before and after.
    expect(compacts(run.events)).toEqual([{ pre: 0, post: 8, trigger: 'manual', window: 258400 }]);
  });
});
