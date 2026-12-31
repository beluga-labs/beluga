import tls from 'node:tls';
import { lowBandwidthNow } from '../../shared/low-bandwidth.js';
import type { Store } from '../store.js';

const MINUTE = 60_000;
/** Trouble from this many places (chats, gh) in this time: worth a look at the link. */
const SOURCES = 2;
const TROUBLE_FOR_MS = 5 * MINUTE;
/** A handshake this slow is a slow link; faster than the other, a good one again. */
export const SLOW_HANDSHAKE_MS = 1_500;
export const GOOD_HANDSHAKE_MS = 1_000;
/** How long a slow link must be quiet before it counts as good. It doubles for one that turns slow again soon. */
export const QUIET_MS = 30 * MINUTE;
const QUIET_MAX_MS = 120 * MINUTE;
const AGAIN_MS = 120 * MINUTE;
/** A link that was quiet but still answers slowly is looked at again after this. */
const LOOK_AGAIN_MS = 10 * MINUTE;
const TICK_MS = 15_000;
const HANDSHAKE_LIMIT_MS = 10_000;

/** How long a handshake took, or that there is no way out at all. */
export type Handshake = number | 'offline';

export interface SlowLinkDeps {
  readonly store: Store;
  readonly handshake?: () => Promise<Handshake>;
  readonly now?: () => number;
}

/**
 * Low-bandwidth mode's word on whether it is on now (`state.lowBandwidth`): the setting, a time it is
 * turned off for, and on Auto whether the link is slow. That is learned from trouble Beluga's own work
 * meets (a dropped connection, a gh call with no answer), and checked with one handshake, so a good
 * link costs nothing and a slow one a few KB.
 */
export class SlowLink {
  private slow = false;
  private readonly trouble = new Map<string, number>();
  private lastTrouble = 0;
  private lookAt = 0;
  private wentGoodAt = -Infinity;
  private quietFor = QUIET_MS;
  private looking = false;
  private readonly timer: NodeJS.Timeout;
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: SlowLinkDeps) {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    this.unsubscribe = deps.store.subscribe(() => this.publish());
    this.publish();
  }

  /** The connection failed for `source` (a chat's channel, gh). */
  async failed(source: string): Promise<void> {
    if (this.deps.store.getState().prefs.lowBandwidth !== 'auto') return;
    const now = this.now;
    this.trouble.set(source, now);
    this.lastTrouble = now;
    for (const [from, at] of this.trouble) if (now - at > TROUBLE_FOR_MS) this.trouble.delete(from);
    if (this.slow || this.trouble.size < SOURCES) return;
    const took = await this.look();
    if (typeof took !== 'number' || took < SLOW_HANDSHAKE_MS) return;
    this.quietFor = this.now - this.wentGoodAt < AGAIN_MS ? Math.min(QUIET_MAX_MS, this.quietFor * 2) : QUIET_MS;
    this.slow = true;
    this.publish();
  }

  /** Whether a slow link is good again, and whether the time the mode was turned off for is over. */
  async tick(): Promise<void> {
    if (this.slow && this.now - this.lastTrouble >= this.quietFor && this.now >= this.lookAt) {
      this.lookAt = this.now + LOOK_AGAIN_MS;
      const took = await this.look();
      if (typeof took === 'number' && took < GOOD_HANDSHAKE_MS) {
        this.slow = false;
        this.wentGoodAt = this.now;
        this.trouble.clear();
      }
    }
    this.publish();
  }

  stop(): void {
    clearInterval(this.timer);
    this.unsubscribe();
  }

  private get now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private async look(): Promise<Handshake | undefined> {
    if (this.looking) return undefined;
    this.looking = true;
    try {
      return await (this.deps.handshake ?? handshake)();
    } finally {
      this.looking = false;
    }
  }

  private publish(): void {
    const { prefs, lowBandwidth } = this.deps.store.getState();
    const on = lowBandwidthNow(prefs, this.slow, this.now);
    if (on !== lowBandwidth) this.deps.store.dispatch({ type: 'low_bandwidth', on });
  }
}

/** One TLS handshake with GitHub, which Beluga talks to anyway. Nothing is asked of it. */
export function handshake(host = 'api.github.com', port = 443): Promise<Handshake> {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = tls.connect({ host, port, servername: host });
    const end = (took: Handshake): void => {
      socket.destroy();
      resolve(took);
    };
    socket.setTimeout(HANDSHAKE_LIMIT_MS, () => end(HANDSHAKE_LIMIT_MS));
    socket.once('secureConnect', () => end(Date.now() - started));
    // Refused or unknown at once: offline. A connection that broke after a while: a bad link.
    socket.once('error', () => end(Date.now() - started >= SLOW_HANDSHAKE_MS ? Date.now() - started : 'offline'));
  });
}
