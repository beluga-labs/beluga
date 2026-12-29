import { describe, expect, it } from 'vitest';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import { NO_BOARD } from '../src/core/board/model.js';
import type { Action, AppState } from '../src/core/store.js';
import type { MachineView } from '../src/machines/machines.js';
import { boardsElsewhere, snapshotOf } from '../packages/mac/src/machines/remote-work.js';
import { type BoardAsk, type KnownProject, boardPage } from '../packages/mac/src/tasks/board-page.js';
import { boardChoices } from '../packages/mac/src/tasks/tasks-model.js';

/**
 * Which board Tasks opens, or why it can't (BLG-1908). Reported: a project opened on the Mac mini
 * first had a board that "does not even open" on the MacBook, which doesn't have the project.
 */

const NOW = 1_800_000_000_000;
const board = NO_BOARD;
const web: KnownProject = { id: 'web', name: 'web', root: '/code/web' };
const unplugged: KnownProject = { id: 'api', name: 'api', root: '/Volumes/Work/api', error: 'ENOENT: no such file or directory' };

const page = (projects: readonly KnownProject[], over: Partial<BoardAsk> = {}) =>
  boardPage({ board, boards: boardChoices(board, projects.filter((p) => p.root && !p.error)), projects, loaded: true, lastRepo: '', lastBoard: '', elsewhere: 0, ...over });

const mini = (status: MachineView['status']): MachineView => ({ id: 'b'.repeat(16), name: 'Mac mini', platform: 'macos', version: '3.15.4', pairedAt: 0, status, skew: 'same', lastSeen: NOW }) as unknown as MachineView;
/** What the MacBook has of the Mac mini, where the project was opened. */
const onMini = (live: boolean) => {
  const project = { id: 'shop', name: 'shop', root: '/code/shop', base: 'main', origin: 'https://github.com/mia/shop', workspaces: [] };
  const state = [{ type: 'projects', projects: [project] }].reduce<AppState>((st, a) => reduceApp(st, a as unknown as Action), initialAppState('room'));
  const task = (id: string, status: string) => ({ id, key: `SHO-${id}`, title: id, status, projectId: 'shop' });
  return [{ machine: mini(live ? 'online' : 'offline'), live, at: NOW, snapshot: { ...snapshotOf(state, NOW), tasks: [task('1', 'todo'), task('2', 'done')] } }];
};

describe('the board of a project that only your other computer has', () => {
  it('is listed with its computer, online and offline', () => {
    for (const live of [true, false]) {
      const [there, ...rest] = boardsElsewhere([{ name: 'web' }], onMini(live));
      expect(rest).toEqual([]);
      expect(there).toMatchObject({ item: { id: 'shop', name: 'shop', open: 1 }, machine: { name: 'Mac mini' }, offline: !live });
    }
  });

  it('is not listed twice when this Mac has the project too', () => {
    expect(boardsElsewhere([{ name: 'my-shop', origin: 'git@github.com:mia/shop.git' }], onMini(true))).toEqual([]);
  });

  it('is offered in place of "No projects yet" on a Mac with no project', () => {
    expect(page([], { elsewhere: 1 })).toEqual({ kind: 'elsewhere' });
    expect(page([])).toEqual({ kind: 'none' });
    expect(page([], { elsewhere: 1, loaded: false })).toEqual({ kind: 'none' });
  });
});

describe('a board that can’t open', () => {
  it('says why, never another board in its place', () => {
    expect(page([web], { asked: 'shop' })).toEqual({ kind: 'gone' });
    expect(page([web, unplugged], { asked: 'api' })).toMatchObject({ kind: 'broken', name: 'api', error: unplugged.error });
    expect(page([unplugged])).toMatchObject({ kind: 'broken', name: 'api' });
  });

  it('opens the board asked for, else the last one, and waits for the projects to load', () => {
    expect(page([web], { asked: 'web' })).toEqual({ kind: 'board', id: 'web' });
    expect(page([web, unplugged])).toEqual({ kind: 'board', id: 'web' });
    expect(page([web], { asked: 'shop', loaded: false })).toEqual({ kind: 'board', id: 'web' });
  });
});
