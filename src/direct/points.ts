import WebSocket from 'ws';
import { type Dial, KNOWN_POINTS, Meeting, type SocketLike } from './meeting.js';
import { random, toHex } from './seal.js';

/**
 * The computer's meeting points (docs/web.md, "Straight to your computer"): it stays at a few that work, found by trying
 * them: a word left at a topic of its own has to come back, once. One that closes is tried again, and another takes its place
 * meanwhile. Only while some phone may look for it there.
 *
 * They are other people's, and there are many Belugas: each computer picks its own few by chance, so no one of them has all
 * of them, and from then on it only listens. Whether one is still there is asked without leaving anything.
 */

/** So many at once: one may go down without anyone noticing. */
const WANTED = 3;
const PROBE_MS = 8_000;
/** Those that didn't work are tried again after this long, longer each time. */
const AGAIN_MS = [30_000, 120_000, 600_000, 3_600_000];
/** A connection through a home's router goes quiet without a word now and then. */
const LOOK_MS = 10 * 60_000;

export const dialPoint: Dial = (url) => new WebSocket(url, { handshakeTimeout: PROBE_MS, maxPayload: 1024 * 1024 }) as unknown as SocketLike;

interface Kept {
  readonly meeting: Meeting;
  /** Its own word came back. */
  works: boolean;
  /** What it listens for to know it still works. */
  readonly own: string;
  heardAt: number;
}

export interface PointsOptions {
  /** Beluga's own or the user's, before the known ones. */
  readonly first?: () => readonly string[];
  readonly dial?: Dial;
  readonly heard: (topic: string, content: string) => void;
  readonly log?: (line: string) => void;
}

export class Points {
  private readonly at = new Map<string, Kept>();
  private readonly failed = new Map<string, { times: number; until: number }>();
  private topics: readonly string[] = [];
  private timer?: NodeJS.Timeout;
  private on = false;
  private readonly changed = new Set<() => void>();
  /** The known ones in an order of this computer's own. */
  private readonly known = [...KNOWN_POINTS].sort(() => Math.random() - 0.5);

  constructor(private readonly opts: PointsOptions) {}

  /** The ones that work now: phones are told these. */
  get working(): readonly string[] {
    return [...this.at].flatMap(([url, k]) => (k.works ? [url] : []));
  }

  /** Be where these topics are heard; none: nowhere. */
  listen(topics: readonly string[]): void {
    this.topics = topics;
    if (!topics.length) return this.stop();
    for (const k of this.at.values()) k.meeting.listen([...topics, k.own]);
    if (this.on) return;
    this.on = true;
    this.fill();
    this.timer = setInterval(() => this.look(), LOOK_MS);
    this.timer.unref();
  }

  async leave(topic: string, content: string): Promise<void> {
    await Promise.all([...this.at.values()].filter((k) => k.works).map((k) => k.meeting.leave(topic, content)));
  }

  /** One of them works (or `ms` went by). */
  async ready(ms: number): Promise<boolean> {
    if (this.working.length) return true;
    return new Promise((resolve) => {
      const done = (ok: boolean): void => {
        clearTimeout(late);
        this.changed.delete(look);
        resolve(ok);
      };
      const look = (): void => void (this.working.length && done(true));
      const late = setTimeout(() => done(false), ms);
      this.changed.add(look);
    });
  }

  /** After a sleep or another network: what it has may be dead without saying so. */
  again(): void {
    if (!this.on) return;
    this.failed.clear();
    for (const [url, k] of [...this.at]) {
      this.at.delete(url);
      k.meeting.close();
    }
    this.fill();
  }

  stop(): void {
    this.on = false;
    clearInterval(this.timer);
    for (const k of this.at.values()) k.meeting.close();
    this.at.clear();
  }

  private fill(): void {
    if (!this.on) return;
    const now = Date.now();
    const all = [...new Set([...(this.opts.first?.() ?? []), ...this.known])].filter((u) => !this.at.has(u) && (this.failed.get(u)?.until ?? 0) <= now);
    // All at once at the start: the first that work stay.
    const room = WANTED - this.working.length;
    if (room > 0) for (const url of all.slice(0, room + 2)) this.tryOne(url);
  }

  private tryOne(url: string): void {
    const own = toHex(random(32));
    const fail = (): void => {
      if (this.at.get(url)?.meeting !== meeting) return;
      clearTimeout(late);
      this.at.delete(url);
      meeting.close();
      const times = (this.failed.get(url)?.times ?? 0) + 1;
      this.failed.set(url, { times, until: Date.now() + AGAIN_MS[Math.min(times - 1, AGAIN_MS.length - 1)]! });
      for (const c of [...this.changed]) c();
      setTimeout(() => this.fill(), 2_000).unref();
    };
    const late = setTimeout(fail, PROBE_MS);
    late.unref();
    const meeting = new Meeting(
      url,
      this.opts.dial ?? dialPoint,
      (topic, content) => {
        const kept = this.at.get(url);
        if (kept) kept.heardAt = Date.now();
        if (topic !== own) return this.opts.heard(topic, content);
        if (!kept || kept.works) return;
        clearTimeout(late);
        if (this.working.length >= WANTED) {
          // Enough already: this one isn't needed now, and nothing is wrong with it.
          this.at.delete(url);
          return meeting.close();
        }
        kept.works = true;
        this.failed.delete(url);
        this.opts.log?.(`direct: meeting point ${url}`);
        for (const c of [...this.changed]) c();
      },
      fail,
    );
    this.at.set(url, { meeting, works: false, own, heardAt: Date.now() });
    void meeting.ready().then(() => meeting.leave(own, 'here'));
    meeting.listen([...this.topics, own]);
  }

  /** Is each still there? It's asked to say again what it listens for, which it confirms; one that stays quiet is as good as gone. */
  private look(): void {
    const asked = Date.now();
    for (const [url, k] of this.at) {
      if (!k.works) continue;
      void k.meeting.ready().then(() => (k.heardAt = Date.now()));
      k.meeting.listen([...this.topics, k.own]);
      setTimeout(() => {
        if (this.at.get(url) !== k || k.heardAt >= asked) return;
        this.opts.log?.(`direct: ${url} went quiet`);
        this.at.delete(url);
        k.meeting.close();
        this.fill();
      }, PROBE_MS).unref();
    }
    this.fill();
  }
}
