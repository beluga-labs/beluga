import type { Access, RunSummary } from '../sentinel/model.js';

/**
 * Run Now on a whale two people share (whales.ts): on which of the two computers it runs, and when the one
 * who pressed stops waiting for the other. Pure: whales.ts asks it, with what it last heard.
 */

/** So long without a sign that the other computer does it, the wait is over. Longer than an older Beluga is quiet while it runs one. */
export const WANT_MS = 90_000;
/** One that answers each press at once said nothing for so long: it is gone, though the link doesn't show it yet. */
export const ANSWER_MS = 10_000;
/** After a wait that came to nothing, the next press runs here for so long. */
export const UNANSWERED_MS = 10 * 60_000;

export interface PressInput {
  /** This computer is its home. */
  readonly home: boolean;
  /** The other computer runs it now, as it said a moment ago. */
  readonly runsThere: boolean;
  /** The other computer is linked and was heard a moment ago. */
  readonly there: boolean;
  /** It was asked a moment ago, and nothing came of it. */
  readonly unanswered: boolean;
}

/** `wait`: it runs there already, and what it finds comes here. `ask`: its home does it. `here`: this computer. */
export function pressWay(p: PressInput): 'here' | 'wait' | 'ask' {
  if (p.runsThere) return 'wait';
  return p.home || !p.there || p.unanswered ? 'here' : 'ask';
}

/** What this person wants from the other computer: a run they pressed for. */
export interface Want {
  readonly at: number;
  /** Which press, so only its own answer counts. */
  readonly q: string;
  /** It said that it runs it. */
  readonly going: boolean;
  /** The last sign of that. */
  readonly sign: number;
  /** Its Beluga answers each press at once (an older one says nothing until the run ended). */
  readonly answers: boolean;
  /** It said goodbye meanwhile. */
  readonly left?: true;
}

/**
 * `here`: this computer does it now. `tell`: it isn't done by itself, as it changes something and the other
 * computer may have done it, or do it still: the person says so with another press.
 */
export function wantNext(w: Want, access: Access, now: number): 'wait' | 'here' | 'tell' {
  if (!w.left && now - Math.max(w.at, w.sign) < (w.answers && !w.going ? ANSWER_MS : WANT_MS)) return 'wait';
  return access === 'look' ? 'here' : 'tell';
}

/** A person started it, not a clock or an event: it counts whenever it was, and is never the same work as another. */
export const byHand = (r: Pick<RunSummary, 'by'>): boolean => r.by === 'you' || r.by === 'phone' || r.by === 'claude';
