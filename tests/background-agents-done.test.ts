import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { room } from './runtime-conformance.js';
import { waitFor } from './helpers.js';

/** Claude Code answering with a sub-agent and a server in the background; then the sub-agent is done. */
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ prompt }: { prompt: AsyncIterable<unknown> }) => {
    const server = { task_id: 's', task_type: 'local_bash', description: 'npm run dev' };
    const result = { type: 'result', subtype: 'success', is_error: false, result: 'ok', modelUsage: {}, total_cost_usd: 0, session_id: 's1' };
    const run = (async function* () {
      for await (const _ of prompt) {
        yield { type: 'system', subtype: 'init', session_id: 's1' };
        yield { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a', task_type: 'local_agent' }, server] };
        yield result;
        yield { type: 'system', subtype: 'background_tasks_changed', tasks: [server] };
        yield { type: 'assistant', message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'all done' }] }, parent_tool_use_id: null, session_id: 's1' };
        yield result;
      }
    })();
    return Object.assign(run, { supportedModels: async () => [], interrupt: async () => undefined, setModel: async () => undefined, setPermissionMode: async () => undefined, close: () => undefined });
  },
}));
const { createClaudeBackend } = await import('../src/agent/runtime/claude/runner.js');
afterEach(() => vi.unstubAllEnvs());

it('says when its background agents are done and only a command is left, so its slot goes to another chat', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-background-'));
  vi.stubEnv('BELUGA_CLAUDE_HOME', home);
  const stop = new AbortController();
  const agents: Array<boolean | undefined> = [];
  const working: boolean[] = [];
  const run = createClaudeBackend({ cwd: home, autoEdit: false, additionalDirectories: [], bridge: room }).run({
    prompt: 'hi', requesterName: 'me', viaAgent: false, context: [], scope: 'full', signal: stop.signal,
    onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true,
    place: { cwd: home, autoEdit: false, additionalDirectories: [], onSession: () => undefined },
    onFollowUps: (send, busy) => void (send && agents.push(busy)),
    onWorking: (on) => void (on !== working.at(-1) && working.push(on)),
  });
  await waitFor(() => agents.length === 2);
  expect(agents).toEqual([true, false]);
  // Agent time (your stats): while the sub-agent works, in its news' turn, and not for the server alone.
  expect(working.at(0)).toBe(true);
  expect(working.at(-1)).toBe(false);
  stop.abort();
  await run.catch(() => undefined);
});
