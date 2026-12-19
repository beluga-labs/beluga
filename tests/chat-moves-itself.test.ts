import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOVE_REASON, decideTool, denyReason } from '../src/agent/policy.js';
import { MacAssistant } from '../src/core/assistant/assistant.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { Store, initialState } from '../src/core/store.js';
import { moveQuestion, movePick } from '../src/core/move-question.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** A chat with no project moves itself into a worktree of a project before it changes files there. */

describe('a chat with no project, writing in a project', () => {
  const ctx = { cwd: '/chats/c1', roots: ['/chats/c1'], autoEdit: true, scope: 'full' as const, yourRun: true, movesFor: ['/work/app'] };

  it('may not change a project’s main folder: it is told to move into a worktree', () => {
    const edit = { file_path: '/work/app/src/a.ts', old_string: 'a', new_string: 'b' };
    expect(decideTool('Edit', edit, ctx)).toBe('deny');
    expect(denyReason('Edit', edit, ctx)).toBe(MOVE_REASON);
    expect(MOVE_REASON).toMatch(/continue_in_worktree/);
  });

  it('still writes in its own folder', () => {
    expect(decideTool('Write', { file_path: '/chats/c1/notes.md', content: 'x' }, ctx)).not.toBe('deny');
  });
});

describe('where the chat moves', () => {
  it('asks with the likely projects first, and Not now', () => {
    const q = moveQuestion(['app', 'web', 'api', 'docs', 'more']);
    expect(q.kind).toBe('question');
    const one = q.kind === 'question' ? q.questions[0]! : undefined;
    expect(one?.question).toBe('Where do you want to work on this?');
    expect(one?.options.map((o) => o.label)).toEqual(['app', 'web', 'api', 'Not now']);
    expect(movePick({ kind: 'answers', answers: { x: 'web' } })).toBe('web');
    expect(movePick({ kind: 'answers', answers: { x: 'other-repo' } })).toBe('other-repo');
    expect(movePick({ kind: 'answers', answers: { x: 'Not now' } })).toBeUndefined();
    expect(movePick({ kind: 'skip' } as never)).toBeUndefined();
  });
});

describe('the Mac tools after the move', () => {
  const ME = 'me';
  const make = () => {
    const store = new Store(initialState('room', 'auto'));
    store.dispatch({ type: 'identity', selfId: ME, isHost: true, home: '/Users/k' });
    store.dispatch({ type: 'prefs', prefs: { yourMacInChats: true } });
    const a = new MacAssistant({ store, dir: mkdtempSync(path.join(os.tmpdir(), 'beluga-move-')), selfId: () => ME, system: pretendSystem(), tidy: false });
    return { a, store };
  };
  const moved = (over: Partial<Workspace>): Workspace => ({ id: 'chat-a1', projectId: 'p1', projectRoot: '/work/app', name: 'x', path: mkdtempSync(path.join(os.tmpdir(), 'beluga-wt-')), kind: 'worktree', createdAt: 1, external: false, ...over }) as Workspace;
  const project = (ws: Workspace): Project => ({ id: 'p1', name: 'app', root: '/work/app', base: 'origin/main', workspaces: [ws] }) as Project;

  it('a chat that moved keeps them, in its worktree', () => {
    const { a, store } = make();
    const ws = moved({ macTools: true, movedFrom: { kind: 'plain', path: '/chats/c1', at: 1 } });
    store.dispatch({ type: 'projects', projects: [project(ws)] });
    expect(a.forPlainChat('ws:chat-a1', ME)?.brief).toMatch(/worktree/);
    expect(a.forPlainChat('ws:chat-a1', 'someone-else')).toBeUndefined();
    a.stop();
  });

  it('a worktree that never was a chat with no project has none', () => {
    const { a, store } = make();
    store.dispatch({ type: 'projects', projects: [project(moved({}))] });
    expect(a.forPlainChat('ws:chat-a1', ME)).toBeUndefined();
    a.stop();
  });
});
