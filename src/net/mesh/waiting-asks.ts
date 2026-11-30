import { z } from 'zod';
import { readJson, writeJson } from './files.js';
import { PeerIdSchema } from './schemas.js';

/**
 * Friend requests to someone you share a channel with who's offline (BLG-1080): kept here
 * (~/.beluga/…/friend-asks-waiting.json) and sent the next time a link with them comes up and
 * their Beluga says it takes friend requests (friend-asks.ts). Only who and since: the one-time
 * invitation is made when it's sent, so a long wait never hands them a link that already ran out.
 */

/** How long a request waits for both of you to be online at once. */
export const WAIT_MS = 14 * 24 * 60 * 60_000;
/** Most requests kept waiting at once (the oldest go first). */
const MAX_WAITING = 50;

const Waiting = z.object({ peerId: PeerIdSchema, name: z.string().max(64), since: z.number().int().nonnegative() });
export type WaitingAsk = z.infer<typeof Waiting>;

/** When a waiting request stops waiting (and your Asked with it). */
export const waitingUntil = (w: WaitingAsk): number => w.since + WAIT_MS;

export class WaitingAsks {
  private list: readonly WaitingAsk[];

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    const parsed = z.array(Waiting).safeParse(readJson(file));
    this.list = parsed.success ? parsed.data : [];
  }

  /** The ones still waiting (any that ran out are let go). */
  all(): readonly WaitingAsk[] {
    const live = this.list.filter((w) => waitingUntil(w) > this.now());
    if (live.length !== this.list.length) this.save(live);
    return this.list;
  }

  get(peerId: string): WaitingAsk | undefined {
    return this.all().find((w) => w.peerId === peerId);
  }

  /** Keep a request for them (asking again starts its wait over): → it. */
  add(peerId: string, name: string): WaitingAsk {
    const w: WaitingAsk = { peerId, name: name.slice(0, 64), since: this.now() };
    this.save([...this.all().filter((x) => x.peerId !== peerId), w].slice(-MAX_WAITING));
    return w;
  }

  /** Sent, or no longer wanted. */
  drop(peerId: string): void {
    if (this.list.some((w) => w.peerId === peerId)) this.save(this.list.filter((w) => w.peerId !== peerId));
  }

  private save(list: readonly WaitingAsk[]): void {
    this.list = list;
    writeJson(this.file, list);
  }
}
