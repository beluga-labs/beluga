/**
 * A chat that moves itself into a worktree (BLG: chats move themselves). When its agent can't tell
 * which project the work is for, Beluga asks you on a card of its own: the likely projects first,
 * and Not now. With Settings › Agent › Move into a worktree on Ask first, it asks before every move.
 */
import type { ClaudeAnswer, ClaudeQuestion } from '../protocol.js';

/** How many projects the card offers (Other… lets you type any). */
const SHOWN = 3;
export const MOVE_NOT_NOW = 'Not now';
export const MOVE_YES = 'Move';
export const MOVE_WHERE = 'Where do you want to work on this?';

const card = (question: string, options: ReadonlyArray<{ label: string; description: string }>): ClaudeQuestion => ({
  kind: 'question',
  questions: [{ question, header: 'Beluga', multiSelect: false, options: [...options] }],
});

/** Where should the chat go: `projects` likely first (the card shows the first few). */
export function moveQuestion(projects: readonly string[]): ClaudeQuestion {
  return card(MOVE_WHERE, [
    ...projects.slice(0, SHOWN).map((name) => ({ label: name, description: `This chat moves into a new worktree of ${name} and goes on there.` })),
    { label: MOVE_NOT_NOW, description: 'This chat stays as it is and changes nothing.' },
  ]);
}

/** The project picked (typed in Other… too); undefined: Not now, or skipped. */
export function movePick(answer: ClaudeAnswer): string | undefined {
  if (answer.kind !== 'answers') return undefined;
  const picked = Object.values(answer.answers)[0]?.trim();
  return picked && picked !== MOVE_NOT_NOW ? picked : undefined;
}

/** Ask first (Settings › Agent): may the chat move into `project`? */
export function moveConfirmQuestion(project: string): ClaudeQuestion {
  return card(`Move this chat into a worktree in ${project}?`, [
    { label: MOVE_YES, description: 'The conversation goes on in a new worktree, on its own branch.' },
    { label: MOVE_NOT_NOW, description: 'This chat stays as it is and changes nothing.' },
  ]);
}

export const moveConfirmed = (answer: ClaudeAnswer): boolean => answer.kind === 'answers' && Object.values(answer.answers)[0]?.trim() === MOVE_YES;
