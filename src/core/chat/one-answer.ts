import { z } from 'zod';

/**
 * One computer of yours answers a chat ask. Every computer of your account gets every message, so
 * each would answer a friend who asks your agent. Instead they settle it between them, with nobody
 * in charge, over the channel between your computers (`chat.claim`):
 *
 *  - The one you used last takes the ask (machines/own-work.ts chatTarget): it says so, waits a
 *    moment (`SETTLE_MS`) in case another did at the same time, and answers. Of two that claim at
 *    once, one that started goes before one that didn't, then the lower address.
 *  - The others wait to hear that. When nobody takes it in `UNCLAIMED_MS` (it just went to sleep, or
 *    can't answer), they claim it themselves, so the ask isn't lost.
 *  - A computer of yours on an older Beluga doesn't know this and answers whatever it gets: the
 *    others leave it to that one, and answer only when it hasn't after `OLDER_MS`.
 *  - An ask that comes late (this computer slept) waits `LATE_MS` for your other computers to link:
 *    one of them may have it already, and says so when they do.
 */

export const CHAT_CLAIM = 'chat.claim';

export const SETTLE_MS = 600;
export const UNCLAIMED_MS = 5_000;
export const OLDER_MS = 2 * 60_000;
export const LATE_MS = 10_000;
/** An ask older than this when it gets here came late. */
const LATE_AFTER_MS = 5_000;
const LOOK_MS = 250;
/** A gap this long between two looks: this computer slept, so it waits for the others again. */
const SLEPT_MS = 15_000;
/** Claims said again to a computer that links, and remembered at most. */
const KEEP_MS = 10 * 60_000;
const MAX_KEPT = 1_000;

const Claim = z.object({ id: z.string().min(1).max(200), started: z.boolean() });

export interface OneAnswerPort {
  /** This computer's address on the network. */
  readonly self: string;
  /** Your account has other computers, linked now or not. */
  hasOthers(): boolean;
  /** Your other computers linked now, by address. */
  linked(): readonly string[];
  /** That computer settles asks this way too (false: an older Beluga, or not heard from yet). */
  follows(address: string): boolean;
  /** The computer that should answer: the one used last. */
  target(): string;
  send(channel: string, payload: unknown, to?: string): number;
}

export interface OneAnswerAsk {
  readonly id: string;
  /** When it was written. */
  readonly ts: number;
  /** An answer of your agent to it is in the chat already. */
  readonly answered: () => boolean;
  /** It is this computer's: answer it. */
  readonly run: () => void;
  /** Another computer of yours has it. */
  readonly left: () => void;
}

interface Held {
  readonly started: boolean;
  readonly at: number;
}

export class OneAnswer {
  /** Asks this computer took. */
  private readonly mine = new Map<string, Held>();
  /** Asks another computer of yours took. */
  private readonly theirs = new Map<string, { readonly from: string; readonly started: boolean }>();
  private readonly waiting = new Map<string, NodeJS.Timeout | undefined>();

  constructor(private readonly port: OneAnswerPort) {}

  /** An ask your agent should answer: here, or on another computer of yours. */
  take(ask: OneAnswerAsk): void {
    if (this.waiting.has(ask.id) || this.mine.has(ask.id)) return;
    this.waiting.set(ask.id, undefined);
    this.look(ask, Date.now());
  }

  /** A frame from another computer of yours. */
  heard(from: string, channel: string, payload: unknown): void {
    if (channel !== CHAT_CLAIM) return;
    const claim = Claim.safeParse(payload);
    if (!claim.success) return;
    const { id, started } = claim.data;
    const held = this.mine.get(id);
    if (held?.started) {
      if (!started) this.port.send(CHAT_CLAIM, { id, started: true }, from);
      return;
    }
    if (held && !started && this.port.self < from) return;
    this.mine.delete(id);
    keep(this.theirs, id, { from, started });
  }

  /** Another computer of yours linked: it hears what this one is answering. */
  linked(address: string): void {
    for (const [id, h] of this.mine) if (Date.now() - h.at < KEEP_MS) this.port.send(CHAT_CLAIM, { id, started: h.started }, address);
  }

  stop(): void {
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
  }

  private look(ask: OneAnswerAsk, from: number, last = from): void {
    const now = Date.now();
    const slept = now - last > SLEPT_MS;
    const since = slept ? now : from;
    if (slept) this.mine.delete(ask.id);
    const again = (ms = LOOK_MS): void => {
      const timer = setTimeout(() => this.look(ask, since, now), ms);
      timer.unref?.();
      this.waiting.set(ask.id, timer);
    };
    const linked = this.port.linked();
    const other = this.theirs.get(ask.id);
    if (other?.started || ask.answered()) {
      this.waiting.delete(ask.id);
      this.mine.delete(ask.id);
      return ask.left();
    }
    if (other) {
      // It went before it started: the ask is free again.
      if (linked.includes(other.from)) return again();
      this.theirs.delete(ask.id);
    }
    // Claimed here, and nobody said otherwise meanwhile.
    if (this.mine.has(ask.id)) return this.start(ask);

    const waited = now - since;
    if (!linked.length) {
      const late = since - ask.ts > LATE_AFTER_MS && this.port.hasOthers();
      return late && waited < LATE_MS ? again() : this.start(ask);
    }
    const patience = linked.some((a) => !this.port.follows(a)) ? OLDER_MS : this.port.target() === this.port.self ? 0 : UNCLAIMED_MS;
    if (waited < patience) return again();
    keep(this.mine, ask.id, { started: false, at: Date.now() });
    this.port.send(CHAT_CLAIM, { id: ask.id, started: false });
    again(SETTLE_MS);
  }

  private start(ask: OneAnswerAsk): void {
    this.waiting.delete(ask.id);
    keep(this.mine, ask.id, { started: true, at: Date.now() });
    this.port.send(CHAT_CLAIM, { id: ask.id, started: true });
    ask.run();
  }
}

/** Set, as the newest: the oldest go first when there are too many. */
function keep<V>(map: Map<string, V>, id: string, value: V): void {
  map.delete(id);
  map.set(id, value);
  if (map.size > MAX_KEPT) map.delete(map.keys().next().value!);
}
