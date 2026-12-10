/**
 * The thread offer (BLG-1252). With Agent threads off, a chat in a main folder that needs a change
 * used to move the whole conversation to a new worktree, and few people knew threads existed. Now
 * the first time, your own chat asks you, on the same card as Claude's questions: a thread (this
 * chat stays, another agent works in a worktree and reports back; it turns Agent threads on), or
 * move this chat (as before; Beluga remembers it and doesn't ask again). Settings › Advanced has both.
 */
import type { ClaudeAnswer, ClaudeQuestion } from '../protocol.js';

export type ThreadOffer = 'ask' | 'move';

/** The two answers, as the card's option labels. */
export const OFFER_THREAD = 'Start a thread';
export const OFFER_MOVE = 'Move this chat';

const QUESTION = (project: string): string => `How should Claude make this change in ${project}?`;

/** The card: one question, two options, the thread first. */
export function threadOfferQuestion(project: string): ClaudeQuestion {
  return {
    kind: 'question',
    questions: [
      {
        question: QUESTION(project),
        header: 'Make a change',
        multiSelect: false,
        options: [
          { label: OFFER_THREAD, description: 'This chat stays open. Another agent works in a new worktree and reports back here. Turns on Agent threads.' },
          { label: OFFER_MOVE, description: 'This conversation goes on in a new worktree. Beluga remembers this and doesn’t ask again.' },
        ],
      },
    ],
  };
}

/** What the person picked: `undefined` when they skipped the card or typed something else (then nothing is remembered). */
export function threadOfferPick(answer: ClaudeAnswer): 'thread' | 'move' | undefined {
  if (answer.kind !== 'answers') return undefined;
  // The card has one question, so its one answer is the pick, whatever key the screen sent it under.
  const picked = Object.values(answer.answers)[0]?.trim();
  return picked === OFFER_THREAD ? 'thread' : picked === OFFER_MOVE ? 'move' : undefined;
}

/** Whether to ask: your own run, threads off, and you haven't picked Move before. */
export function offersThread(prefs: { readonly agentThreads: boolean; readonly threadOffer: ThreadOffer }, yours: boolean): boolean {
  return yours && !prefs.agentThreads && prefs.threadOffer === 'ask';
}
