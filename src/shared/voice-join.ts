/**
 * The first words, when you spoke before Claude listened: the computer's own model writes down the
 * start of the recording (`head`), Claude wrote the rest (`rest`), and both have a few words in the
 * middle. No imports, runs anywhere.
 */

const plain = (w: string): string => w.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** At least this many words in a row must be the same in both. */
const SAME = 2;
/** Claude's first words may be cut off in the middle ("ttings page"): this many may be left out. */
const CLIPPED = 2;

/**
 * One text of both, or undefined when they don't meet (then the whole recording is written down
 * by the computer's model instead: a guess could lose or repeat words).
 */
export function joinHead(head: string, rest: string): string | undefined {
  const h = head.split(/\s+/).filter(Boolean);
  const r = rest.split(/\s+/).filter(Boolean);
  const hp = h.map(plain);
  const rp = r.map(plain);
  for (let skip = 0; skip <= CLIPPED; skip++) {
    if (rp.length - skip < SAME) break;
    // The last place they meet: the head may say the same words twice.
    for (let at = hp.length - SAME; at >= 0; at--) {
      if (!Array.from({ length: SAME }, (_, i) => i).every((i) => hp[at + i] && hp[at + i] === rp[skip + i])) continue;
      if (at < skip) continue;
      const before = h.slice(0, at);
      if (!before.length) return r.slice(skip).join(' ');
      // Claude began its text with a capital: mid-sentence now, so the word is as the head has it.
      return [...before, h[at]!, ...r.slice(skip + 1)].join(' ');
    }
  }
  return undefined;
}
