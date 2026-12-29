// Relative, not @beluga: the root's tests and typecheck read this file too.
import { type BoardState } from '../../../../src/core/board/model.js';
import { type BoardChoice, boardToShow } from './tasks-model.js';

/**
 * What the Tasks page shows (BLG-1908): a board, or why there is none. It never puts another board
 * in place of the one you asked for without a word. No DOM here (tests/mac-board-page.test.ts).
 */
export type BoardPage =
  | { readonly kind: 'board'; readonly id: string }
  /** Its project is here, but its folder can't be read (moved, or its disk isn't connected). */
  | { readonly kind: 'broken'; readonly name: string; readonly root: string; readonly error: string }
  /** The board asked for isn't on this computer (any more). */
  | { readonly kind: 'gone' }
  /** No project here, but your other computers have boards. */
  | { readonly kind: 'elsewhere' }
  /** No project yet, or they are still loading (NoProjects says which). */
  | { readonly kind: 'none' };

/** A project as the state has it: only one with a root is a folder you added. */
export interface KnownProject {
  readonly id: string;
  readonly name: string;
  readonly root: string;
  readonly error?: string;
}

export interface BoardAsk {
  readonly board: BoardState;
  /** The boards that can show here (tasks-model.ts boardChoices). */
  readonly boards: readonly BoardChoice[];
  readonly projects: readonly KnownProject[];
  /** The first look at the project folders is done: before it, a missing project means nothing. */
  readonly loaded: boolean;
  readonly asked?: string | undefined;
  readonly lastRepo: string;
  readonly lastBoard: string;
  /** How many boards only your other computers have. */
  readonly elsewhere: number;
}

const broken = (p: KnownProject): BoardPage => ({ kind: 'broken', name: p.name, root: p.root, error: p.error ?? '' });

export function boardPage({ board, boards, projects, loaded, asked, lastRepo, lastBoard, elsewhere }: BoardAsk): BoardPage {
  if (asked && !boards.some((b) => b.id === asked)) {
    const project = projects.find((p) => p.id === asked);
    if (project?.root && project.error) return broken(project);
    if (!project && loaded) return { kind: 'gone' };
  }
  const id = boardToShow(board, boards, asked, lastRepo, lastBoard);
  if (id) return { kind: 'board', id };
  const unread = projects.find((p) => p.root && p.error);
  if (unread) return broken(unread);
  return loaded && elsewhere > 0 ? { kind: 'elsewhere' } : { kind: 'none' };
}
