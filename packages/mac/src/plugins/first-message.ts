import { z } from 'zod';

/**
 * The first message of a new chat that a plugin's page starts itself (`beluga.chat`'s `onSubmit`): what
 * the page gets, and what its answer may be. Nothing here needs the window to load.
 */

export interface FirstMessage {
  /** As any message goes: its images as links and its other files as paths, in the words. */
  readonly text: string;
  /** Only what you picked in this box. */
  readonly model?: string;
  readonly effort?: string;
  /** The runtime, as `beluga_chat_launch` names it. */
  readonly agent?: string;
}

/** Starts the chat → its id. */
export type StartsChat = (first: FirstMessage) => Promise<string>;

/** Whether a page's chat needs all your trust: one that adds to what you send, or gets what you wrote. */
export const needsTrust = (spec: { readonly note?: unknown; readonly submits?: boolean | undefined }): boolean => Boolean(spec.note) || spec.submits === true;

const Answer = z.object({ chat: z.string().trim().min(1).max(200) });
const Refusal = z.object({ error: z.string().trim().min(1) });

/** The first messages a page has now, each until it answers or the page goes. `send` gives it one. */
export function firstMessages(send: (key: string, message: FirstMessage & { readonly n: number }) => void) {
  const waiting = new Map<unknown, { readonly resolve: (chat: string) => void; readonly reject: (err: Error) => void }>();
  let last = 0;
  return {
    ask: (key: string, first: FirstMessage): Promise<string> =>
      new Promise((resolve, reject) => {
        waiting.set(++last, { resolve, reject });
        send(key, { ...first, n: last });
      }),
    /** What the page said of message `n`: once, and only of one it was given. */
    answer: (n: unknown, said: unknown): void => {
      const it = waiting.get(n);
      if (!it) return;
      waiting.delete(n);
      const made = Answer.safeParse(said);
      if (made.success) return it.resolve(made.data.chat);
      const why = Refusal.safeParse(said);
      it.reject(new Error(why.success ? why.data.error.slice(0, 300) : 'the plugin gave no chat'));
    },
    drop: (): void => {
      for (const it of waiting.values()) it.reject(new Error('the plugin’s page closed'));
      waiting.clear();
    },
  };
}
