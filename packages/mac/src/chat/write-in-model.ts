/** When a message a button sent writes in, and its pace (write-in.ts plays it). */

/** Only a message that just came: older ones (opening a chat, scrolling back) show as they are. */
export const FRESH_MS = 4000;
/** How long one word takes to show. */
export const WORD_MS = 220;
/** The most time between one word and the next: a short message reads at a calm pace. */
const MAX_STEP_MS = 28;
/** The longest the words take to start, however many there are: a long message never drags. */
const SPREAD_MS = 380;

/** Time between one word starting and the next: shorter for a longer message. */
export function stepMs(words: number): number {
  if (words <= 1) return 0;
  return Math.min(MAX_STEP_MS, SPREAD_MS / (words - 1));
}

/** How long the whole message takes to write in. */
export function writeInMs(words: number): number {
  return Math.round(stepMs(words) * Math.max(0, words - 1) + WORD_MS);
}

/** More words on screen than this write in without the blur: cheaper, and at that pace it can't be seen anyway. */
export const BLUR_MAX_WORDS = 150;

/** The longest any message takes. */
export const MAX_MS = SPREAD_MS + WORD_MS;

/** Whether this row's message should write in now. */
export function shouldWriteIn(input: { id: string; ts: number; now: number; claimed: boolean; seen: ReadonlySet<string> }): boolean {
  if (input.claimed || input.seen.has(input.id)) return false;
  const age = input.now - input.ts;
  return age >= -1000 && age < FRESH_MS;
}
