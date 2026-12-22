import { z } from 'zod';

/**
 * What an agent on a factory may ask the computer of the member it works for (BLG-1701), and the
 * answer, as they cross the member's one link (factory/member-link.ts). Browser-safe: zod only.
 * The member's computer decides every one (machines/factory-asks.ts); nothing here grants anything.
 */

/** The most of one file that is sent, and of an answer as a whole. */
export const MAX_ASK_FILE_BYTES = 128 * 1024;
export const MAX_ASK_ANSWER_CHARS = 256 * 1024;
export const MAX_ASK_COMMAND = 500;
export const MAX_ASK_SECONDS = 120;

const project = z.string().trim().min(1).max(200);

export const ComputerWant = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('projects') }),
  z.object({ kind: z.literal('read'), path: z.string().min(1).max(1000), project: project.optional() }),
  z.object({ kind: z.literal('run'), command: z.string().min(1).max(MAX_ASK_COMMAND), project: project.optional(), timeoutSec: z.number().int().min(1).max(MAX_ASK_SECONDS).optional() }),
]);
export type ComputerWant = z.infer<typeof ComputerWant>;

export const ComputerAsk = z.object({
  /** The factory's chat it is for ("ws:<id>"): the computer checks it against its own record. */
  chat: z.string().min(1).max(200),
  want: ComputerWant,
});
export type ComputerAsk = z.infer<typeof ComputerAsk>;

/** `working`: it is being answered. `asking`: a card waits for the member. */
export const AskAck = z.enum(['working', 'asking']);
export type AskAck = z.infer<typeof AskAck>;

export const ComputerAnswer = z.object({
  /** `not_here`: this computer has no record of the chat (another of the member's may). */
  state: z.enum(['sent', 'refused', 'declined', 'unanswered', 'not_here']),
  text: z.string().max(MAX_ASK_ANSWER_CHARS),
});
export type ComputerAnswer = z.infer<typeof ComputerAnswer>;

/** An Always for This Project of yours: a project's files, or one exact command in it, for one factory. */
export interface FactoryAlways {
  readonly id: string;
  readonly factory: string;
  readonly factoryName: string;
  readonly root: string;
  readonly project: string;
  /** Unset: the project's files. */
  readonly command?: string;
}
