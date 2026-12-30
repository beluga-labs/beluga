import type { NeedsYou, NudgeNeed } from './protocol.js';
import type { Nudge } from './push.js';

/**
 * What a phone was told and hasn't confirmed (1.90, docs/companion.md "None lost, none twice").
 * A nudge into a link that just died, or while the phone was out of reach, used to be gone: now it
 * waits here until the phone says it got it (`told`), and is told again when the phone is back.
 * In memory: a daemon that restarts starts from what waits then, as before.
 */

/** Older than this isn't news any more: the phone's inbox has it. */
export const NUDGE_KEPT_MS = 12 * 3_600_000;
/** The most kept per phone (the oldest go first). */
export const NUDGES_KEPT = 40;

interface Kept {
  readonly nudge: Nudge;
  readonly at: number;
}

export class NudgeBox {
  private readonly phones = new Map<string, readonly Kept[]>();
  /** The needs each phone was told of: taken down there once they're answered elsewhere. */
  private readonly needs = new Map<string, ReadonlySet<string>>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Told, or to be told: a newer one about the same thing takes the older one's place. */
  add(phone: string, nudge: Nudge): void {
    const same = (k: Kept): boolean => k.nudge.id === nudge.id || (nudge.collapse !== undefined && k.nudge.collapse === nudge.collapse);
    this.phones.set(phone, [...(this.phones.get(phone) ?? []).filter((k) => !same(k)), { nudge, at: nudge.at ?? this.now() }].slice(-NUDGES_KEPT));
    if (nudge.need) this.needs.set(phone, new Set([...(this.needs.get(phone) ?? []), nudge.need.id]));
  }

  /** The phone has these. */
  told(phone: string, ids: readonly string[]): void {
    const left = (this.phones.get(phone) ?? []).filter((k) => !k.nudge.id || !ids.includes(k.nudge.id));
    this.set(phone, left);
  }

  /** Take what still matters: recent, and (about something that waits for you) still waiting. The box is empty after. */
  take(phone: string, live: ReadonlySet<string>): Nudge[] {
    const since = this.now() - NUDGE_KEPT_MS;
    const kept = this.phones.get(phone) ?? [];
    this.phones.delete(phone);
    return kept.filter((k) => k.at >= since && (!k.nudge.need || live.has(k.nudge.need.id))).map((k) => k.nudge);
  }

  /** You're looking at the phone: its inbox shows all of it. */
  clear(phone: string): void {
    this.phones.delete(phone);
  }

  /** Needs this phone was told of that wait no more (said once). */
  settled(phone: string, live: ReadonlySet<string>): string[] {
    const told = this.needs.get(phone);
    if (!told) return [];
    const gone = [...told].filter((id) => !live.has(id));
    if (gone.length) this.needs.set(phone, new Set([...told].filter((id) => live.has(id))));
    return gone;
  }

  /** A removed phone: nothing is kept for it. */
  forget(phone: string): void {
    this.phones.delete(phone);
    this.needs.delete(phone);
  }

  private set(phone: string, kept: readonly Kept[]): void {
    if (kept.length) this.phones.set(phone, kept);
    else this.phones.delete(phone);
  }
}

/** Buttons a notification has room for (Android shows three). */
const BUTTONS = 3;
/** Android hands a notification's data around in one small parcel: a bigger answer opens the app instead. */
const ANSWER_MAX = 8_000;

/**
 * How a need is answered on the notification itself. Only what's safe to answer from two lines:
 * a yes that must be read whole first (`readFirst`) has none, several picks and one of a group of
 * questions open the app (the next question is the same item, and wouldn't notify again).
 */
export function nudgeNeed(n: NeedsYou): NudgeNeed {
  if (n.group || n.multi || n.link) return { id: n.id };
  const buttons = n.actions.filter((a) => !(n.readFirst && a.tone !== 'danger'));
  // More options than fit: a few of them would hide the others.
  const picks = (n.choices?.length ?? 0) > BUTTONS ? [] : buttons.slice(0, BUTTONS);
  const need: NudgeNeed = { id: n.id, ...(picks.length ? { actions: picks } : {}), ...(n.answer?.text ? { answer: n.answer } : {}) };
  return JSON.stringify(need).length > ANSWER_MAX ? { id: n.id } : need;
}
