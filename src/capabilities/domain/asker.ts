/** Whose message a past conversation has, as far as the line that Beluga puts before each one says. Pure. */

/** What comes before that line when a message took the group chat along (agent/prompt.ts buildPrompt). */
const CHAT = 'Recent group chat (context only;';
const CHAT_END = '</chat>\n\nRequest from ';
const LINE = 'Request from ';

/**
 * `you`: the line names you, and nobody else with you. `other`: anyone else, or no way to tell.
 * Undefined: no such line, so Beluga didn't send it. A prompt that Beluga or an agent wrote for a run
 * of yours names you too: this says whose run it is, never who wrote the words.
 */
export function askerOf(message: string, you: readonly string[]): 'you' | 'other' | undefined {
  if (!message.startsWith(CHAT)) return message.startsWith(LINE) ? named(message.slice(LINE.length), you) : undefined;
  const [, after, ...more] = message.split(CHAT_END);
  // Anyone writes in the chat, and in the request: of two such lines, either may be a fake.
  return after === undefined || more.length ? 'other' : named(after, you);
}

const named = (rest: string, you: readonly string[]): 'you' | 'other' => (you.some((name) => name && rest.startsWith(`${name}:\n`)) ? 'you' : 'other');
