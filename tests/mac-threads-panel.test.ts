import { describe, expect, it } from 'vitest';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import { type ThreadFamilySource, startedHere, startedWords, threadFamilyView, threadStarts, threadStateOf } from '../packages/mac/src/threads/threads-model.js';

const thread = (parent: string, startedAt = 1, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ parent, parentTitle: 'parent', root: parent, depth: 1, task: 't', startedAt, owed: [], ...extra });
const ws = (id: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: id, kind: 'chat', projectId: 'p', external: false, path: `/${id}`, projectRoot: '/p', createdAt: 1, ...extra }) as Workspace;
const source = (workspaces: Workspace[], on = true, homes: string[] = []): ThreadFamilySource =>
  ({ assistant: { chats: [], active: 'one' }, prefs: { agentThreads: on }, projects: [{ id: 'p', name: 'p', root: '/p', workspaces }], log: [], approvals: [], questions: [], plans: { plans: homes.map((home, i) => ({ id: `plan${i}`, home })) }, board: { issues: [] } }) as unknown as ThreadFamilySource;
const done = (state: 'done' | 'failed' = 'done') => ({ state, summary: 's', at: 2, delivered: true });

describe('a thread’s mark and state', () => {
  it('BLG-1619: an owed turn whose card ended is not Queued, and the parent stops waiting on it', () => {
    const kid = ws('kid', { thread: thread('ws:top', 1, { owed: ['r'], outcome: done() }) });
    const ended = { ...source([ws('top'), kid]), log: [{ type: 'agent', requestId: 'r', channel: 'ws:kid', status: 'done', ts: 1, endTs: 2, steps: [], subagents: [], text: 'ok' }] } as never;
    expect(threadStateOf(ended, kid)).toBe('done');
    expect(startedWords(startedHere(ended, 'ws:top'))).toEqual({ lead: '1 thread', needs: 0, working: false });
  });
});

describe('the Threads panel', () => {
  const panel = (workspaces: Workspace[], extra: object = {}): ThreadFamilySource => ({ ...source(workspaces), self: { defaultAgent: { runtime: 'claude', label: 'Claude' } }, ...extra }) as ThreadFamilySource;
  const running = (id: string) => ({ type: 'agent', channel: `ws:${id}`, status: 'started', steps: [], subagents: [], text: '', ts: 1 });

  it('Stop all reaches every working descendant, deepest first, and no archived or settled one', () => {
    const top = ws('top');
    const list = [top, ws('kid', { thread: thread('ws:top', 1) }), ws('grand', { thread: thread('ws:kid', 2) }), ws('over', { thread: thread('ws:top', 3, { outcome: done() }) }), ws('kept', { thread: thread('ws:top', 4), archived: true } as Partial<Workspace>)];
    const view = threadFamilyView(panel(list, { log: [running('kid'), running('grand'), running('kept')] }), top, [])!;
    expect(view.stoppable).toEqual(['grand', 'kid']);
    expect(view.rows.map((r) => r.id)).toEqual(['kid', 'over']);
    expect(view.running).toBe(1);
  });

  it('a thread in another project says which, in the panel, above the box and in the chat; one in the same project does not', () => {
    const top = ws('top');
    const away = ws('away', { kind: 'worktree', projectId: 'q', thread: thread('ws:top', 1) });
    const near = ws('near', { kind: 'worktree', thread: thread('ws:top', 2) });
    const nested = ws('nested', { kind: 'worktree', projectId: 'q', thread: thread('ws:away', 3) });
    const st = panel([], { projects: [{ id: 'p', name: 'vaas', root: '/p', workspaces: [top, near] }, { id: 'q', name: 'beluga', root: '/q', workspaces: [away, nested] }] });
    const said = (rows: readonly { id: string; projects?: readonly { name: string }[] }[]) => rows.map((r) => [r.id, r.projects?.[0]?.name]);
    const expected = [['away', 'beluga'], ['near', undefined]];
    expect(said(threadFamilyView(st, top, [])!.rows)).toEqual(expected);
    expect(said(threadStarts(st, 'ws:top'))).toEqual(expected);
    expect(said(startedHere(st, 'ws:top').rows)).toEqual(expect.arrayContaining(expected));
    expect(said(threadFamilyView(st, away, [])!.rows)).toEqual([['nested', undefined]]);
  });

  it('a chat waits on no thread that does not report back', () => {
    const list = [ws('top'), ws('kid', { thread: thread('ws:top', 1, { silent: true }) })];
    expect(startedWords(startedHere(panel(list, { log: [running('kid')] }), 'ws:top')).lead).toBe('1 thread working');
  });

  it('lists a chat of its own only while it works and will report back', () => {
    const top = ws('top');
    const own = (extra: Partial<ThreadRecord>) => ws('kid', { thread: thread('ws:top', 1, { own: true, ...extra }) });
    const shown = (kid: Workspace, log: unknown[]) => startedHere(panel([top, kid], { log }), 'ws:top').rows.map((r) => r.id);
    expect(shown(own({}), [running('kid')])).toEqual(['kid']);
    expect(shown(own({ silent: true }), [running('kid')])).toEqual([]);
    expect(shown(own({ outcome: done() }), [])).toEqual([]);
    expect(threadFamilyView(panel([top, own({})], { log: [running('kid')] }), top, [])!.stoppable).toEqual([]);
  });

  it('threads.stop stops one child through the host, and refuses a chat that is no thread', () => {
    const stopped: string[] = [];
    const session = { host: { stopRun: (c: string) => stopped.push(c) }, workspaces: { manager: { find: (id: string) => (id === 'kid' ? ws('kid', { thread: thread('ws:top') }) : ws(id)) } } };
    HANDLERS['threads.stop'](session as never, 'kid');
    expect(stopped).toEqual(['ws:kid']);
    expect(() => HANDLERS['threads.stop'](session as never, 'top')).toThrow('not a child thread');
  });
});
