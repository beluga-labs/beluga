import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { onlyOf, scratchAgents, scratchWorktrees } from '../packages/mac/src/layout/panel/scratch-threads.js';
import { withAgentScratch } from '../src/agent/runtime/claude/subagents.js';
import { findAgentScratch } from '../src/core/claude-code/output-files.js';
import { SCRATCH_DIR } from '../src/shared/scratch-dir.js';
import { agentScratchRoot, agentTitles } from '../src/workspaces/agent-scratch.js';
import { listScratch } from '../src/workspaces/scratch.js';

describe('a sub-agent’s own scratch folder', () => {
  it('goes in the worktree its chat works in now, not the one the session started in', () => {
    const [first, second] = [path.resolve('/w/first'), path.resolve('/w/second')];
    expect(agentScratchRoot(first, [second], path.join(second, 'packages/mac'))).toBe(second);
    expect(agentScratchRoot(first, [second], first)).toBe(first);
    // A folder that only starts with the same words, or is none of the chat's.
    expect(agentScratchRoot(first, [second], `${second}-old`)).toBe(first);
  });

  it('is listed apart from the chat’s own files, under its title, and found again from where the agent ran', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'beluga-agent-scratch-'));
    const scratch = path.join(root, SCRATCH_DIR);
    const call = 'toolu_01EtdtgS3KfJicTmznyNn779';
    withAgentScratch('Agent', { description: 'Last phone layouts', prompt: 'Look at it' }, call, scratch);
    // More files than one list shows: they never push the chat's own out of it.
    for (let i = 0; i < 320; i++) writeFileSync(path.join(scratch, 'agents/TmznyNn779', `${i}.txt`), 'x');
    writeFileSync(path.join(scratch, 'mine.png'), 'x');
    mkdirSync(path.join(root, 'packages/mac'), { recursive: true });

    const files = await listScratch(root);
    const agents = await agentTitles(root, files);
    const list = { root, dir: scratch, files, ...(agents ? { agents } : {}) };
    expect(scratchAgents(list).map((a) => a.title)).toEqual(['Last phone layouts']);
    expect(onlyOf(list, undefined).files.map((f) => f.path)).toEqual([`${SCRATCH_DIR}/mine.png`]);
    expect(onlyOf(list, 'TmznyNn779').files).toHaveLength(200);
    expect(files.some((f) => f.path.endsWith('.agent.json'))).toBe(false);
    expect(findAgentScratch('/elsewhere', path.join(root, 'packages/mac'), call).root).toBe(root);
  });

  it('has its own entry in each of the chat’s worktrees, which are named by branch within one project', () => {
    const tree = (id: string, project: string, name: string) => ({ ws: { id }, project, name });
    const same = scratchWorktrees([tree('a', 'beluga', 'beluga · link'), tree('b', 'beluga', 'beluga · phone')], 'a');
    expect([same.first, ...same.others.map((t) => t.title)]).toEqual(['link', 'phone']);
    expect(scratchWorktrees([tree('a', 'beluga', 'beluga'), tree('b', 'site', 'site')], 'a').others.map((t) => t.title)).toEqual(['site']);
    expect(scratchWorktrees([], 'a').others).toEqual([]);

    const list = { files: [{ path: `${SCRATCH_DIR}/agents/x1/a.png`, size: 1, mtime: 1 }] };
    expect([...scratchAgents(list), ...scratchAgents(list, undefined, 'b')].map((t) => [t.id, t.ws])).toEqual([['agent:x1', undefined], ['agent:b:x1', 'b']]);
  });
});
