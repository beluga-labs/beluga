import { describe, expect, it } from 'vitest';
import { hasRowsInside } from '../packages/mac/src/layout/project-rows.js';
import { conversationEntries, projectTally } from '../packages/mac/src/layout/attention-model.js';
import { guestsOf, hasOwnRow, nestingOf } from '../packages/mac/src/layout/nesting.js';
import { snapshotOf } from '../packages/mac/src/machines/remote-work.js';
import { rowHolders } from '../src/core/threads/holder.js';
import { putAwayIdOf } from '../src/core/threads/whole-chat.js';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { Action, AppState } from '../src/core/store.js';
import { otherProjectsOf } from '../src/workspaces/listed-in.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';

/** Which worktrees the sidebar draws under a chat, and that none is ever left with no row. */

const ws = (id: string, over: Partial<Workspace> = {}): Workspace => ({ id, projectRoot: '/api', name: id, path: `/wt/${id}`, kind: 'worktree', createdAt: 1, projectId: 'api', external: false, ...over });
const chat = (id: string, over: Partial<Workspace> = {}): Workspace => ws(id, { kind: 'chat', projectId: 'web', ...over });
const thread = (parent: string): ThreadRecord => ({ parent: `ws:${parent}`, parentTitle: parent, root: `ws:${parent}`, depth: 1, task: 't', startedAt: 1, owed: [] });
const apply = (s: AppState, ...actions: Action[]): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const state = (list: readonly Workspace[], prefs: { agentThreads?: boolean; chatCategories?: boolean } = {}): AppState =>
  apply(
    initialAppState('room'),
    { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } },
    { type: 'projects', projects: ['chats', 'web', 'api', 'docs'].map((id) => ({ id, name: id, root: id === 'chats' ? '' : `/${id}`, base: '', workspaces: list.filter((w) => w.projectId === id) })) },
    { type: 'prefs', prefs: { agentThreads: false, chatCategories: false, ...prefs } },
  );

const works = ws('works', { chat: 'top' });
const hand = ws('hand', { external: true, inChat: 'top' });
const task = ws('task', { startedInChat: 'ws:top' });
const kid = ws('kid', { thread: thread('top') });

describe('worktrees under their chat', () => {
  it('Archive and Delete on a chat’s last live worktree take the whole chat; on one of several, or with the chat archived, that one', () => {
    const at = (...list: Workspace[]) => putAwayIdOf(state(list).projects, 'works');
    expect(at(chat('top'), works)).toBe('top');
    expect(at(chat('top'), works, ws('second', { chat: 'top', archived: true }))).toBe('top');
    expect(at(chat('top'), works, ws('second', { chat: 'top' }))).toBe('works');
    expect(at(chat('top', { archived: true }), works)).toBe('works');
  });
});

describe('a chat of its own that another chat started', () => {
  it('has its own row, with Agent threads on or off; a thread that is part of the chat sits under it', () => {
    for (const agentThreads of [true, false]) {
      const s = state([chat('top'), { ...kid, thread: { ...thread('top'), own: true } }, ws('near', { projectId: 'web', thread: thread('top') })], { agentThreads });
      const nesting = nestingOf(s);
      expect([nesting.under.has('kid'), hasOwnRow(nesting, 'kid'), rowHolders(s).has('kid')]).toEqual([false, true, false]);
      expect(hasRowsInside(s, s.projects[2]!, [])).toBe(true);
      expect(snapshotOf(s).projects.find((p) => p.id === 'api')!.workspaces.map((w) => w.id)).toEqual(['kid']);
      expect(nesting.under.get('near') ?? rowHolders(s).get('near')).toBe('top');
    }
  });
});

describe('a thread in several projects', () => {
  it('has a row in Chats, with its projects, and none under its chat or in a project', () => {
    const many = chat('many', { projectId: 'chats', projectRoot: '', worktrees: ['a', 'b'], thread: { ...thread('top'), own: true } });
    const s = state([chat('top'), many, ws('a', { chat: 'many' }), ws('b', { chat: 'many', projectId: 'docs' })], { agentThreads: true });
    expect([rowHolders(s).has('many'), hasOwnRow(nestingOf(s), 'many'), rowHolders(s).get('a'), rowHolders(s).get('b')]).toEqual([false, true, 'many', 'many']);
    expect(s.projects.filter((p) => guestsOf(s, p.id).length)).toEqual([]);
    expect(otherProjectsOf(s.projects, many, 'ws:top').map((p) => p.name)).toEqual(['api', 'docs']);
  });
});

describe('the project a chat is listed in', () => {
  /** The projects whose lists have the chat's row: its own, and those it is a guest in. */
  const listedIn = (s: AppState): string[] => s.projects.filter((p) => guestsOf(s, p.id).some((w) => w.id === 'top') || (p.workspaces.some((w) => w.id === 'top') && hasOwnRow(nestingOf(s), 'top'))).map((p) => p.id);
  const there = (s: AppState): string[] => snapshotOf(s).projects.filter((p) => p.workspaces.some((w) => w.id === 'top')).map((p) => p.id);
  const entry = (s: AppState): string | undefined => conversationEntries(s).flatMap((e) => (e.kind === 'workspace' && e.ws.id === 'top' ? [e.project?.id] : []))[0];
  const top = chat('top', { worktrees: ['works', 'second'] });

  it('is the one other project all its worktrees are in, here and on your other computers', () => {
    const s = state([top, works]);
    expect([listedIn(s), there(s), entry(s)]).toEqual([['api'], ['api'], 'api']);
    expect([hasRowsInside(s, s.projects[1]!, []), hasRowsInside(s, s.projects[2]!, [])]).toEqual([false, true]);
  });

  it('stays its own with no worktree, with one there too, or with worktrees in several others', () => {
    const own = [
      state([top]),
      state([top, works, ws('second', { chat: 'top', projectId: 'web' })]),
      state([top, works, ws('second', { chat: 'top', projectId: 'docs' })]),
    ];
    for (const s of own) expect([listedIn(s), there(s), entry(s)]).toEqual([['web'], ['web'], 'web']);
    // An archived worktree elsewhere doesn't count.
    expect(listedIn(state([top, works, ws('second', { chat: 'top', projectId: 'docs', archived: true })]))).toEqual(['api']);
  });

  it('counts its news in that project only, with the worktrees under it', () => {
    const s = { ...state([top, works, ws('task', { startedInChat: 'ws:top', projectId: 'web' })]), unread: { 'ws:top': 1, 'ws:task': 1 } };
    expect(s.projects.map((p) => projectTally(s, p).unread)).toEqual([0, 0, 2, 0]);
  });

  it('leaves the chat that started it when that one is in another project, and takes what it started along', () => {
    const started = state([chat('first'), { ...top, startedInChat: 'ws:first' }, works, ws('task', { startedInChat: 'ws:top', projectId: 'web' })]);
    expect([listedIn(started), there(started), entry(started)]).toEqual([['api'], ['api'], 'api']);
    expect(snapshotOf(started).projects.find((p) => p.id === 'api')!.workspaces.map((w) => w.id).sort()).toEqual(['task', 'top', 'works']);
    // Both in one project: it stays under the chat that started it.
    const together = state([chat('first', { projectId: 'api' }), { ...top, startedInChat: 'ws:first' }, works]);
    expect([nestingOf(together).under.get('top'), nestingOf(together).home.get('top'), there(together)]).toEqual(['first', 'api', ['api']]);
  });

  it('a chat of no project is listed in Chats and in the project it works in', () => {
    const s = state([chat('top', { projectId: 'chats', projectRoot: '', worktrees: ['works'] }), works]);
    expect(listedIn(s)).toEqual(['chats', 'api']);
  });
});
