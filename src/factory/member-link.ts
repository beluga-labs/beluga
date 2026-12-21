import { type DaemonFrame, IPC_VERSION, encodeFrame, parseDaemonFrame } from '../ipc/protocol.js';
import { LINK_TOKEN } from '../machines/door.js';
import type { MessageSocket } from '../net/transport.js';
import { applyEvents } from '../shared/factory-events.js';
import type { FactoryView } from '../shared/factory.js';

/**
 * A member daemon's one link to a factory (BLG-1640, decision live-link-lean). Not one per window,
 * screen or call: every call on the factory goes over it, each with its own id, and the factory
 * pushes its view on it: whole once (factory_snapshot), then as versioned change events. A missed
 * version asks for one snapshot. Its hello asks for the feed, so no domain state comes over it.
 * A drop: calls in flight fail, the view shows offline, and it links again with backoff.
 */

export interface FactoryLinkOptions {
  /** A fresh end-to-end link to the factory (Machines.openLink). */
  readonly open: () => Promise<MessageSocket>;
  readonly version: string;
  /** The factory's view as this member sees it, each time it changes; `online` false once the link is gone. */
  readonly onView: (view: FactoryView | undefined, online: boolean) => void;
  readonly callTimeoutMs?: number;
  /** Waits before linking again after a drop, in turn (the last repeats). */
  readonly backoffMs?: readonly number[];
  readonly log?: (line: string) => void;
}

/** What the link has done (tests count links and frames, BLG-1640). */
export interface FactoryLinkStats {
  /** Links opened. */
  links: number;
  /** Calls sent. */
  calls: number;
  /** Snapshots taken (the first, and one per gap or relink). */
  snapshots: number;
  /** Event batches applied. */
  batches: number;
  /** Snapshots this link asked for after a gap. */
  resyncs: number;
}

const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** Closes that won't change by trying again: no longer a member (4010), another protocol (4004), unexpected hello (4001). The next call tries once. */
const FINAL_CODES: ReadonlySet<number> = new Set([4001, 4004, 4010]);

interface Pending {
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: Error) => void;
  readonly timer: NodeJS.Timeout;
}

export class FactoryLink {
  readonly stats: FactoryLinkStats = { links: 0, calls: 0, snapshots: 0, batches: 0, resyncs: 0 };
  private socket?: MessageSocket;
  private opening?: Promise<MessageSocket>;
  private readonly pending = new Map<string, Pending>();
  private nextId = 0;
  private v = -1;
  private resyncing = false;
  private current?: FactoryView;
  private retry?: NodeJS.Timeout;
  private failures = 0;
  private closed = false;
  private readonly snapshotWaiters = new Set<() => void>();

  constructor(private readonly opts: FactoryLinkOptions) {}

  /** The factory as last heard on this link. */
  view(): FactoryView | undefined {
    return this.current;
  }

  get open(): boolean {
    return this.socket?.isOpen === true;
  }

  /** Linked, with the factory's view in hand (links now when it isn't). */
  async ready(timeoutMs = this.opts.callTimeoutMs ?? 20_000): Promise<FactoryView | undefined> {
    await this.connect();
    if (this.v >= 0) return this.current;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.snapshotWaiters.delete(done);
        reject(new Error('The factory didn’t answer in time'));
      }, timeoutMs);
      timer.unref?.();
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      this.snapshotWaiters.add(done);
    });
    return this.current;
  }

  /** One call on the factory, as this member, over the one link. */
  async call(method: string, args: readonly unknown[]): Promise<unknown> {
    const socket = await this.connect();
    const id = `f${++this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('The factory didn’t answer in time'));
      }, this.opts.callTimeoutMs ?? 20_000);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.stats.calls++;
      socket.send(encodeFrame({ t: 'call', id, method, args: [...args] }));
    });
  }

  /** Gone for good (a factory you left, the app stopping). */
  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    this.socket?.close(1000);
    this.failAll('The link to the factory closed');
  }

  /** The open link, or one opened now (one at a time: concurrent callers share it). */
  private connect(): Promise<MessageSocket> {
    if (this.closed) return Promise.reject(new Error('The link to the factory closed'));
    if (this.socket?.isOpen) return Promise.resolve(this.socket);
    clearTimeout(this.retry);
    this.retry = undefined;
    this.opening ??= this.dial().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  private async dial(): Promise<MessageSocket> {
    let socket: MessageSocket;
    try {
      socket = await this.opts.open();
    } catch (err) {
      this.dropped();
      throw err;
    }
    this.stats.links++;
    return new Promise((resolve, reject) => {
      let welcomed = false;
      const timer = setTimeout(() => {
        if (welcomed) return;
        socket.close(1000);
        reject(new Error('The factory didn’t answer in time'));
      }, this.opts.callTimeoutMs ?? 20_000);
      timer.unref?.();
      socket.on('message', (text) => {
        let frame: DaemonFrame;
        try {
          frame = parseDaemonFrame(text);
        } catch {
          return;
        }
        if (frame.t === 'welcome') {
          welcomed = true;
          clearTimeout(timer);
          this.socket = socket;
          this.failures = 0;
          this.v = -1;
          return resolve(socket);
        }
        if (frame.t === 'bye') {
          if (!welcomed) reject(new Error(frame.reason));
          return;
        }
        this.heard(socket, frame);
      });
      socket.once('close', (code) => {
        clearTimeout(timer);
        if (!welcomed) reject(new Error('The factory closed the link'));
        if (this.socket === socket) this.socket = undefined;
        this.dropped(FINAL_CODES.has(code));
      });
      socket.send(encodeFrame({ t: 'hello', token: LINK_TOKEN, ipc: IPC_VERSION, kind: 'cli', version: this.opts.version, caps: [], feed: 'factory' }));
    });
  }

  private heard(socket: MessageSocket, frame: DaemonFrame): void {
    if (frame.t === 'result') {
      const p = this.pending.get(frame.id);
      if (!p) return;
      this.pending.delete(frame.id);
      clearTimeout(p.timer);
      if (frame.ok) p.resolve(frame.value);
      else p.reject(new Error(frame.error ?? 'It failed'));
      return;
    }
    if (frame.t === 'factory_snapshot') {
      this.stats.snapshots++;
      this.v = frame.v;
      this.resyncing = false;
      this.current = frame.view;
      this.opts.onView(this.current, true);
      for (const done of [...this.snapshotWaiters]) done();
      this.snapshotWaiters.clear();
      return;
    }
    if (frame.t !== 'factory_events') return;
    // A gap (or events before any snapshot): one snapshot, and nothing applied until it comes.
    if (!this.current || frame.v !== this.v + 1) {
      if (this.resyncing) return;
      this.resyncing = true;
      this.stats.resyncs++;
      socket.send(encodeFrame({ t: 'factory_resync' }));
      return;
    }
    this.v = frame.v;
    this.stats.batches++;
    this.current = applyEvents(this.current, frame.events);
    this.opts.onView(this.current, true);
  }

  /** The link went (or never came): calls in flight fail, the view goes offline, and it links again later (not when the factory said no for good). */
  private dropped(final = false): void {
    this.failAll('The factory closed the link');
    this.v = -1;
    this.resyncing = false;
    if (this.closed) return;
    this.opts.onView(this.current, false);
    if (this.retry || final) return;
    const steps = this.opts.backoffMs ?? BACKOFF_MS;
    const wait = steps[Math.min(this.failures, steps.length - 1)]!;
    this.failures++;
    // Jitter, so members don't all come back at once after the factory restarts.
    this.retry = setTimeout(
      () => {
        this.retry = undefined;
        void this.connect().catch((err: unknown) => this.opts.log?.(`factory link: ${err instanceof Error ? err.message : String(err)}`));
      },
      wait + Math.floor(Math.random() * wait * 0.2),
    );
    this.retry.unref?.();
  }

  private failAll(why: string): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
    }
    this.pending.clear();
  }
}
