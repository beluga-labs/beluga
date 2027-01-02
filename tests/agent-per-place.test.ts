import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { encodeProjectDir } from '../src/agent/runtime/claude/claude-sessions.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import type { AgentRef } from '../src/protocol.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { screenOver } from './helpers.js';

/** BLG-445: each place carries its agent, and a session id only ever goes back to the runtime that made it. */

const CODEX: AgentRef = { runtime: 'codex', label: 'Codex', model: 'gpt-5-codex' };
const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

describe('a place and its agent', () => {
  let ctl: WorkspaceController;
  let manager: WorkspaceManager;
  let wsStore: WorkspaceStore;
  let store: Store;
  let claudeHome: string;

  beforeEach(async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-agent-place-')));
    const repo = path.join(base, 'code', 'app');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '--bare', '-b', 'main', path.join(base, 'app.git')], { stdio: 'pipe' });
    sh(repo, 'init', '-b', 'main');
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-m', 'init');
    sh(repo, 'remote', 'add', 'origin', path.join(base, 'app.git'));
    sh(repo, 'push', '-u', 'origin', 'main');
    sh(repo, 'remote', 'set-head', 'origin', 'main');
    wsStore = new WorkspaceStore(path.join(base, 'home'));
    wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
    store = new Store(initialState('room'));
    manager = new WorkspaceManager(wsStore);
    ctl = new WorkspaceController({ manager, store, shares: new ShareService([]), selfId: () => 'me', toast: () => undefined, intend: screenOver(store).intend, askClaude: () => undefined, claudeHome: path.join(base, 'claude') });
    claudeHome = path.join(base, 'claude');
    await ctl.refresh();
  });

  const projectId = () => store.getState().projects.find((p) => p.root)!.id;

  it("never gives one runtime's session id to another", async () => {
    const ws = (await ctl.newWorktree(projectId(), 'switch', { quiet: true }))!;
    const ch = `ws:${ws.id}`;
    ctl.place(ch)!.onSession('claude-session');
    expect(ctl.place(ch)?.resume).toBe('claude-session');
    manager.setAgent(ws.id, CODEX);
    expect(ctl.place(ch)).toMatchObject({ agent: CODEX, resume: undefined, forkSession: false });
    ctl.place(ch)!.onSession('codex-thread');
    expect(manager.find(ws.id)).toMatchObject({ sessionId: 'codex-thread', sessionRuntime: 'codex' });
    expect(ctl.place(ch)?.resume).toBe('codex-thread');
    // Back to Claude: the Codex thread is not Claude's to resume.
    manager.setAgent(ws.id, undefined);
    expect(ctl.place(ch)?.resume).toBeUndefined();
  });

  it('a same-runtime model change keeps the conversation (BLG-447 regression)', async () => {
    const ws = (await ctl.newWorktree(projectId(), 'models', { quiet: true }))!;
    const ch = `ws:${ws.id}`;
    ctl.place(ch)!.onSession('claude-session');
    manager.setModel(ws.id, 'opus');
    expect(ctl.place(ch)).toMatchObject({ model: 'opus', resume: 'claude-session' });
    manager.setAgent(ws.id, { runtime: 'claude', label: 'Claude', model: 'haiku' });
    expect(ctl.place(ch)).toMatchObject({ model: 'haiku', resume: 'claude-session', agent: { runtime: 'claude', model: 'haiku' } });
  });

  it('a chat that moved to worktrees shows its temp files in the Scratch of the one it runs in, once', async () => {
    const chat = await manager.createChat(projectId(), 'pairing');
    const { wt: first } = await manager.attachWorktree(chat.id, 'one', { project: projectId() });
    const { wt: second } = await manager.attachWorktree(chat.id, 'two', { project: projectId() });
    await ctl.refresh();
    ctl.place(`ws:${chat.id}`)!.onSession('s1');
    const temp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'bsp-')));
    try {
      const shot = path.join(temp, 'sim.png');
      writeFileSync(shot, 'x');
      const filed = path.join(claudeHome, 'projects', encodeProjectDir(first.path));
      mkdirSync(filed, { recursive: true });
      const read = { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: shot } };
      writeFileSync(path.join(filed, 's1.jsonl'), `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), cwd: first.path, message: { role: 'assistant', content: [read] } })}\n`);
      const shown = async (id: string) => (await ctl.scratch(id))?.temp?.map((f) => f.path);
      expect(await shown(first.id)).toEqual([shot]);
      expect(await shown(chat.id)).toEqual([shot]);
      expect(await shown(second.id)).toBeUndefined();
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
