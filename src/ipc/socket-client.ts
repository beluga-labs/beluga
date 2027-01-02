import { ClientStore, type DomainSource } from '../client/client-store.js';
import type { Intent } from '../core/intents.js';
import type { Action, DomainState } from '../core/store.js';
import { replay, withDefaults } from './state-compat.js';
import type { PtyExit } from '../terminal/pty-host.js';
import type { AttachOptions, PtyLink } from '../terminal/emulator.js';
import type { Args, Method } from './api.js';
import { type ApiProxy, type ClientKind, type BelugaClient, type HelloKind, type PhoneMirror, type PhoneMirrorStatus, type PhoneTouchData, type PhoneVideoPiece, apiProxy, failureWords, toastsFailure } from './client.js';
import type { Result } from './handlers.js';
import { AWAY_WORDS, AwayError, type ComeBack, type LinkState, LATE_UNSURE_WORDS, TOO_LATE_WORDS, UNSURE_WORDS, type WaitingCall, isRead, isSend, stillWanted, waitBefore, whenAway } from './coming-back.js';
import { type Cap, type ClientFrame, type DaemonFrame, IPC_VERSION, encodeFrame, parseDaemonFrame } from './protocol.js';

/** The parts of the standard WebSocket we use (the browser's, or Node's global one). */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

/** What this screen can do when the daemon asks (its clipboard, its notifications…). */
export type Capabilities = Partial<Record<Cap, (...args: never[]) => unknown>>;

export interface SocketClientOptions {
  readonly url: string;
  readonly token: string;
  readonly kind: HelloKind;
  readonly version: string;
  readonly launchDir?: string;
  readonly caps?: Capabilities;
  /** Make the socket (default: the global WebSocket). */
  readonly connect?: (url: string) => SocketLike;
  /** Give up waiting for the daemon's welcome after this long. */
  readonly timeoutMs?: number;
  /** After a newer daemon's action this screen can't replay, a fresh snapshot this long after (several in that time: one). */
  readonly catchUpMs?: number;
  /** A browser's page on the web port: it outlives its socket, and goes on where it was (docs/web.md, Coming back). */
  readonly comeBack?: ComeBack;
}

/** A call that has no answer yet. */
interface Pending {
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: Error) => void;
  readonly method: Method;
  readonly args: readonly unknown[];
  readonly at: number;
  /** It went out (on this socket or one before it). */
  sent: boolean;
}

/** An open socket that says nothing for this long is asked; no answer in PROBE_MS, it's gone. */
const QUIET_MS = 20_000;
const PROBE_MS = 6_000;
/** Just looked at again: a socket that died in the background shouldn't hold you up. */
const WAKE_PROBE_MS = 2_500;
/** Dropped sooner than this after it came back: the next try waits, as after one that failed. */
const SETTLED_MS = 5_000;

const OPEN = 1;
/** The web port's closing code for a browser that's signed out or locked (daemon/web.ts REVOKED_CLOSE). */
const SIGNED_OUT = 4401;
/** How soon after a newer daemon's action this screen can't replay it asks for a fresh snapshot. */
const CATCH_UP_MS = 5000;

/** The daemon's shared state, kept in step by replaying its actions. */
class Replica implements DomainSource {
  private readonly listeners = new Set<() => void>();

  private state: DomainState;

  constructor(
    state: DomainState,
    public seq: number,
  ) {
    this.state = withDefaults(state);
  }

  getState = (): DomainState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /**
   * Apply the next action: `ok`; `resync` when one was missed or the reducer threw on it (nothing
   * applied: ask for a fresh snapshot now); `behind` when it came from a newer daemon and this
   * reducer doesn't know it (skipped: a fresh snapshot soon). See state-compat.ts.
   */
  apply(seq: number, action: Action): 'ok' | 'resync' | 'behind' {
    if (seq <= this.seq) return 'ok';
    if (seq !== this.seq + 1) return 'resync';
    const { state, outcome } = replay(this.state, action);
    if (outcome === 'failed') return 'resync';
    this.seq = seq;
    if (state !== this.state) this.set(state);
    return outcome === 'unknown' ? 'behind' : 'ok';
  }

  reset(state: DomainState, seq: number): void {
    this.seq = seq;
    this.set(withDefaults(state));
  }

  /** Many at once (what a page missed), drawn once. */
  batch(work: () => void): void {
    const before = this.state;
    this.holding = true;
    try {
      work();
    } finally {
      this.holding = false;
    }
    if (this.state !== before) this.set(this.state);
  }

  private holding = false;

  private set(next: DomainState): void {
    this.state = next;
    if (!this.holding) for (const l of [...this.listeners]) l();
  }
}

/** One terminal as this screen sees it: bytes in, keys out, and how it ended. */
class SocketTerm implements PtyLink {
  running = true;
  exited: PtyExit | undefined;
  private size: { readonly cols: number; readonly rows: number } | undefined;
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<(exit: PtyExit) => void>();
  private buffered: string[] = [];

  constructor(
    private readonly key: string,
    private readonly sendFrame: (frame: ClientFrame) => void,
    private readonly forget: () => void,
    private readonly flow = false,
  ) {}

  /** Ask for the program's output (again, on a new socket: the screen is wiped first, as its last lines come whole). */
  attach(again = false): void {
    if (again && this.exited) return;
    if (again) this.data('\x1bc');
    this.sendFrame({ t: 'term_attach', term: this.key, ...(this.flow ? { flow: true } : {}) });
    if (again && this.size) this.sendFrame({ t: 'term_resize', term: this.key, ...this.size });
  }

  write(data: string, reply?: boolean): void {
    this.sendFrame({ t: 'term_input', term: this.key, data, ...(reply ? { reply: true } : {}) });
  }

  resize(cols: number, rows: number): void {
    this.size = { cols, rows };
    this.sendFrame({ t: 'term_resize', term: this.key, cols, rows });
  }

  ack(chars: number): void {
    if (chars > 0) this.sendFrame({ t: 'term_ack', term: this.key, chars });
  }

  onData(listener: (data: string) => void): () => void {
    // What arrived before anyone listened (the backlog) goes to the first listener.
    if (this.buffered.length) {
      listener(this.buffered.join(''));
      this.buffered = [];
    }
    this.dataListeners.add(listener);
    return () => void this.dataListeners.delete(listener);
  }

  onExit(listener: (exit: PtyExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => void this.exitListeners.delete(listener);
  }

  close(): void {
    this.sendFrame({ t: 'term_detach', term: this.key });
    this.forget();
  }

  data(data: string): void {
    if (!this.dataListeners.size) this.buffered.push(data);
    for (const l of [...this.dataListeners]) l(data);
  }

  status(running: boolean, exited?: PtyExit): void {
    this.running = running;
    if (!exited || this.exited) return;
    this.exited = exited;
    for (const l of [...this.exitListeners]) l(exited);
  }
}

/** One phone's live screen as this screen sees it (BLG-173): frames in, keys out via the API. */
class SocketPhoneMirror implements PhoneMirror {
  private readonly frameListeners = new Set<(f: PhoneFrameData) => void>();
  private readonly statusListeners = new Set<(s: PhoneMirrorStatus) => void>();
  private readonly videoListeners = new Set<(p: PhoneVideoPiece) => void>();
  private readonly touchListeners = new Set<(t: PhoneTouchData) => void>();

  constructor(
    private readonly device: string,
    private readonly sendFrame: (frame: ClientFrame) => void,
    private readonly forget: () => void,
    private readonly opts: { fps?: number; max?: number; video?: boolean } = {},
  ) {}

  /** Ask for the phone's screen (again, on a new socket). */
  watch(): void {
    const { fps, max, video } = this.opts;
    this.sendFrame({ t: 'phone_watch', device: this.device, ...(fps ? { fps } : {}), ...(max ? { max } : {}), ...(video ? { video: true } : {}) });
  }

  onFrame(listener: (f: PhoneFrameData) => void): () => void {
    this.frameListeners.add(listener);
    return () => void this.frameListeners.delete(listener);
  }
  onVideo(listener: (p: PhoneVideoPiece) => void): () => void {
    this.videoListeners.add(listener);
    return () => void this.videoListeners.delete(listener);
  }
  onTouch(listener: (t: PhoneTouchData) => void): () => void {
    this.touchListeners.add(listener);
    return () => void this.touchListeners.delete(listener);
  }
  onStatus(listener: (s: PhoneMirrorStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => void this.statusListeners.delete(listener);
  }
  close(): void {
    this.sendFrame({ t: 'phone_unwatch', device: this.device });
    this.forget();
  }
  frame(f: PhoneFrameData): void {
    for (const l of [...this.frameListeners]) l(f);
  }
  video(p: PhoneVideoPiece): void {
    for (const l of [...this.videoListeners]) l(p);
  }
  touch(t: PhoneTouchData): void {
    for (const l of [...this.touchListeners]) l(t);
  }
  status(s: PhoneMirrorStatus): void {
    for (const l of [...this.statusListeners]) l(s);
  }
}

type PhoneFrameData = { b64: string; mime: string; w: number; h: number };

/**
 * A screen attached to the beluga daemon over its local WebSocket (the Mac app).
 * Browser-safe.
 */
export class SocketClient implements BelugaClient {
  readonly store: ClientStore;
  readonly api: ApiProxy;
  readonly kind: ClientKind;
  readonly launchDir: string;
  /** How many screens are attached (this one included). */
  clients = 1;
  private nextId = 0;
  private readonly pending = new Map<string, Pending>();
  /** Reads waiting for the link, by what they ask: asked again meanwhile, it's the same one. */
  private readonly waitingReads = new Map<string, Promise<unknown>>();
  private readonly intentListeners = new Set<(intent: Intent) => void>();
  private readonly callListeners = new Set<(method: Method, args: readonly unknown[], done: Promise<unknown>) => void>();
  private readonly closeListeners = new Set<(reason: string) => void>();
  private readonly terms = new Map<string, SocketTerm>();
  private readonly phones = new Map<string, SocketPhoneMirror>();
  private closed = false;
  // A snapshot was asked for and hasn't come yet.
  private resyncing = false;
  // A newer daemon's action was skipped: a snapshot is asked for when this goes off.
  private catchUp: ReturnType<typeof setTimeout> | undefined;
  /** Pings waiting for their pong, by id (BLG-1467: a pong answers only its own ping). */
  private readonly pongs = new Map<string, () => void>();
  private pingSeq = 0;

  // ---- a page that outlives its socket (opts.comeBack)
  private linkNow: LinkState = { state: 'on' };
  private readonly linkListeners = new Set<() => void>();
  /** The daemon start it's attached to. */
  private boot: string | undefined;
  /** The daemon's record of this page, as its last welcome said. */
  private page: string | undefined;
  /** Which try this is: an older one's socket is never heard. */
  private round = 0;
  /** Tries since it was last well. */
  private tries = 0;
  private trying: { readonly socket: SocketLike | undefined; readonly at: number } | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private beat: ReturnType<typeof setInterval> | undefined;
  private probe: ReturnType<typeof setTimeout> | undefined;
  private heardAt = Date.now();
  private joinedAt = Date.now();
  private offWake: (() => void) | undefined;
  private attention: ClientFrame | undefined;
  private waitingNow: readonly WaitingCall[] = [];
  private readonly unsentListeners = new Set<(call: WaitingCall, why: string) => void>();

  private constructor(
    private socket: SocketLike,
    private readonly replica: Replica,
    private clientId: string,
    private version: string,
    private readonly opts: SocketClientOptions,
  ) {
    this.kind = opts.kind;
    this.launchDir = opts.launchDir ?? '';
    this.store = new ClientStore(replica, (a) => {
      this.attention = { t: 'attention', attention: { shown: [...a.shown], visible: [...a.visible], files: a.files, front: a.front } };
      this.send(this.attention);
    });
    this.api = apiProxy((method, args) => this.invoke(method, args));
    if (!opts.comeBack) return;
    this.offWake = opts.comeBack.onWake?.(() => this.wake());
    this.beat = setInterval(() => {
      if (!opts.comeBack!.idle?.() && Date.now() - this.heardAt >= QUIET_MS) this.check();
    }, QUIET_MS / 2);
  }

  /** What the daemon calls this screen (another one each time it comes back). */
  get id(): string {
    return this.clientId;
  }

  /** The daemon's version: another one after it updated while this page was away. */
  get daemonVersion(): string {
    return this.version;
  }

  /** Connect, say hello, and wait for the daemon's welcome. */
  static connect(opts: SocketClientOptions): Promise<SocketClient> {
    const make = opts.connect ?? ((url: string) => new (globalThis as unknown as { WebSocket: new (u: string) => SocketLike }).WebSocket(url));
    const socket = make(opts.url);
    return new Promise((resolve, reject) => {
      let client: SocketClient | undefined;
      const early: string[] = [];
      const timer = setTimeout(() => {
        reject(new Error('The beluga daemon did not answer'));
        socket.close();
      }, opts.timeoutMs ?? 10_000);
      socket.onopen = () => {
        const hello: ClientFrame = { t: 'hello', token: opts.token, ipc: IPC_VERSION, kind: opts.kind, version: opts.version, caps: Object.keys(opts.caps ?? {}) as Cap[], ...(opts.launchDir ? { launchDir: opts.launchDir } : {}), ...(opts.comeBack ? { resume: { screen: opts.comeBack.screen } } : {}) };
        socket.send(encodeFrame(hello));
      };
      socket.onmessage = (ev) => {
        const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
        if (client) return client.receive(text);
        const frame = parseDaemonFrame(text);
        if (frame.t === 'bye') {
          clearTimeout(timer);
          return reject(new Error(frame.reason));
        }
        if (frame.t !== 'welcome') return void early.push(text);
        clearTimeout(timer);
        client = new SocketClient(socket, new Replica(frame.snapshot, frame.seq), frame.clientId, frame.version, opts);
        client.clients = frame.clients;
        client.boot = frame.boot;
        client.page = frame.page;
        for (const e of early) client.receive(e);
        resolve(client);
      };
      socket.onclose = (ev) => {
        clearTimeout(timer);
        if (!client) return reject(new Error(ev.reason || 'Could not reach the beluga daemon'));
        client.dropped(socket, ev.code, ev.reason || 'The beluga daemon went away');
      };
      socket.onerror = () => undefined;
    });
  }

  /**
   * One round trip to the daemon (for a computer's screen, through the door to the computer and
   * back, BLG-792) → its ms. Never settles while the link is down; the caller times it out.
   */
  ping(): Promise<number> {
    const sent = Date.now();
    const id = `p${++this.pingSeq}`;
    // Pings lost to a link that dropped are let go, a few at most kept waiting.
    if (this.pongs.size >= 8) this.pongs.delete(this.pongs.keys().next().value as string);
    return new Promise((resolve) => {
      this.pongs.set(id, () => resolve(Date.now() - sent));
      this.send({ t: 'ping', id });
    });
  }

  call<M extends Method>(method: M, ...args: Args<M>): Promise<Result<M>> {
    return this.invoke(method, args) as Promise<Result<M>>;
  }

  /** A call the screen makes by itself and has a fallback for: its failure raises no toast. */
  quietly<M extends Method>(method: M, ...args: Args<M>): Promise<Result<M>> {
    return this.invoke(method, args, true) as Promise<Result<M>>;
  }

  private invoke(method: Method, args: readonly unknown[], quiet = false): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('Not connected to Beluga'));
    // Left-out trailing arguments stay left out (JSON would turn them into null).
    const list = [...args];
    while (list.length && list[list.length - 1] === undefined) list.pop();
    const away = this.linkNow.state === 'away';
    if (away && whenAway(method, quiet, this.pending.size) === 'refuse') return Promise.reject(new AwayError(AWAY_WORDS));
    const question = away && isRead(method) ? JSON.stringify([method, list]) : undefined;
    const asked = question === undefined ? undefined : this.waitingReads.get(question);
    if (asked) return asked;
    const id = String(++this.nextId);
    const promise = new Promise<unknown>((resolve, reject) => {
      const call: Pending = { resolve, reject, method, args: list, at: Date.now(), sent: false };
      this.pending.set(id, call);
      if (!away) this.sendCall(id, call);
    });
    if (question !== undefined) this.waitingReads.set(question, promise);
    if (away && isSend(method)) this.tellWaiting();
    if (!quiet && toastsFailure(method)) promise.catch((err: unknown) => (err instanceof AwayError ? undefined : this.store.dispatch({ type: 'toast', text: failureWords(err), level: 'error' })));
    for (const l of [...this.callListeners]) l(method, args, promise);
    return promise;
  }

  private sendCall(id: string, call: Pending): void {
    // Only an open socket takes it: one that is just gone leaves it waiting for the next.
    if (this.opts.comeBack && this.socket.readyState !== OPEN) return;
    call.sent = true;
    const done = this.opts.comeBack ? Number(this.pending.keys().next().value) : undefined;
    this.send({ t: 'call', id, method: call.method, args: [...call.args], ...(done !== undefined ? { done } : {}) });
  }

  /** Hear each call as it goes (a factory's screen shows its actions at once: BLG-1676); `done` settles with it. */
  onCall(listener: (method: Method, args: readonly unknown[], done: Promise<unknown>) => void): () => void {
    this.callListeners.add(listener);
    return () => void this.callListeners.delete(listener);
  }

  onIntent(listener: (intent: Intent) => void): () => void {
    this.intentListeners.add(listener);
    return () => void this.intentListeners.delete(listener);
  }

  /** Called once when the connection ends (daemon quit, or close()). */
  onClose(listener: (reason: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => void this.closeListeners.delete(listener);
  }

  attachTerminal(key: string, opts: AttachOptions = {}): PtyLink {
    this.terms.get(key)?.close();
    const term = new SocketTerm(key, (f) => this.send(f), () => {
      if (this.terms.get(key) === term) this.terms.delete(key);
    }, opts.flow);
    this.terms.set(key, term);
    term.attach();
    return term;
  }

  watchPhone(device: string, opts: { fps?: number; max?: number; video?: boolean } = {}): PhoneMirror {
    this.phones.get(device)?.close();
    const mirror = new SocketPhoneMirror(device, (f) => this.send(f), () => {
      if (this.phones.get(device) === mirror) this.phones.delete(device);
    }, opts);
    this.phones.set(device, mirror);
    mirror.watch();
    return mirror;
  }

  close(): void {
    if (this.closed) return;
    this.socket.close(1000, 'bye');
    this.ended('closed');
  }

  /** Ask once for a fresh snapshot: actions keep coming until it arrives, each also out of step. */
  private resync(): void {
    if (this.resyncing) return;
    this.resyncing = true;
    this.send({ t: 'resync' });
  }

  private send(frame: ClientFrame): void {
    if (!this.closed && this.socket.readyState === OPEN) this.socket.send(encodeFrame(frame));
  }

  private receive(text: string): void {
    this.heard();
    const frame = parseDaemonFrame(text);
    switch (frame.t) {
      case 'action':
        switch (this.replica.apply(frame.seq, frame.action)) {
          case 'resync':
            this.resync();
            return;
          case 'behind':
            // A newer daemon's action (a paired computer on a later Beluga): what it changed comes with a
            // snapshot, one for a burst of them, so a chatty newer daemon isn't asked for one per action.
            this.catchUp ??= setTimeout(() => {
              this.catchUp = undefined;
              this.resync();
            }, this.opts.catchUpMs ?? CATCH_UP_MS);
            return;
          case 'ok':
            return;
        }
        return;
      case 'snapshot':
        this.replica.reset(frame.snapshot, frame.seq);
        this.resyncing = false;
        clearTimeout(this.catchUp);
        this.catchUp = undefined;
        return;
      case 'result': {
        const p = this.pending.get(frame.id);
        if (!p) return;
        this.pending.delete(frame.id);
        if (this.waitingNow.length) this.tellWaiting();
        if (frame.ok) p.resolve(frame.value);
        else p.reject(new Error(frame.error ?? 'failed'));
        return;
      }
      case 'intent':
        this.store.applyIntent(frame.intent);
        for (const l of [...this.intentListeners]) l(frame.intent);
        return;
      case 'cap_call':
        void this.runCap(frame.id, frame.cap, frame.args);
        return;
      case 'term_data':
        this.terms.get(frame.term)?.data(frame.data);
        return;
      case 'term_status':
        this.terms.get(frame.term)?.status(frame.running, frame.exited);
        return;
      case 'phone_frame':
        this.phones.get(frame.device)?.frame({ b64: frame.b64, mime: frame.mime, w: frame.w, h: frame.h });
        return;
      case 'phone_video':
        this.phones.get(frame.device)?.video({ b64: frame.b64, key: frame.key, ts: frame.ts, w: frame.w, h: frame.h, sw: frame.sw, sh: frame.sh });
        return;
      case 'phone_touch':
        this.phones.get(frame.device)?.touch(frame.touch);
        return;
      case 'phone_mirror':
        this.phones.get(frame.device)?.status({ on: frame.on, ...(frame.route ? { route: frame.route } : {}), ...(frame.error ? { error: frame.error } : {}), ...(frame.video ? { video: frame.video } : {}), ...(frame.note ? { note: frame.note } : {}) });
        return;
      case 'clients':
        this.clients = frame.count;
        return;
      case 'bye':
        // A page that comes back tries again once its socket closes: the daemon restarts, or went for a while.
        if (!this.opts.comeBack) this.ended(frame.reason);
        return;
      case 'pong': {
        // A bare pong (an older daemon) answers the oldest ping.
        const key = frame.id ?? this.pongs.keys().next().value;
        const done = key === undefined ? undefined : this.pongs.get(key);
        if (key !== undefined) this.pongs.delete(key);
        done?.();
        return;
      }
      case 'welcome':
        return;
    }
  }

  private async runCap(id: string, cap: Cap, args: readonly unknown[]): Promise<void> {
    const fn = this.opts.caps?.[cap] as ((...a: unknown[]) => unknown) | undefined;
    try {
      if (!fn) throw new Error(`This screen can't ${cap}`);
      const value = await fn(...args);
      this.send({ t: 'cap_result', id, ok: true, ...(value === undefined ? {} : { value }) });
    } catch (err) {
      this.send({ t: 'cap_result', id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // ---- coming back (docs/web.md): only with opts.comeBack

  /** Whether it's attached now, or since when it isn't. */
  get link(): LinkState {
    return this.linkNow;
  }

  onLink(listener: () => void): () => void {
    this.linkListeners.add(listener);
    return () => void this.linkListeners.delete(listener);
  }

  /** Words of yours that wait to go (the same list until it changes). */
  get waiting(): readonly WaitingCall[] {
    return this.waitingNow;
  }

  /** Words that went out just before the daemon restarted, and nobody knows whether they arrived. */
  onUnsure(listener: (call: WaitingCall, why: string) => void): () => void {
    this.unsentListeners.add(listener);
    return () => void this.unsentListeners.delete(listener);
  }

  private setLink(next: LinkState): void {
    this.linkNow = next;
    for (const l of [...this.linkListeners]) l();
  }

  private tellWaiting(): void {
    this.waitingNow = [...this.pending].filter(([, c]) => isSend(c.method)).map(([id, c]) => ({ id: Number(id), method: c.method, args: c.args, at: c.at }));
    for (const l of [...this.linkListeners]) l();
  }

  private heard(): void {
    this.heardAt = Date.now();
    clearTimeout(this.probe);
    this.probe = undefined;
  }

  /** Is anyone still there? A phone that changed networks has a socket that looks open and isn't. */
  private check(within = PROBE_MS): void {
    if (this.linkNow.state !== 'on' || this.probe) return;
    const socket = this.socket;
    this.send({ t: 'ping' });
    this.probe = setTimeout(() => {
      this.probe = undefined;
      if (this.socket !== socket || this.linkNow.state !== 'on') return;
      socket.close();
      this.dropped(socket, 1006, 'No answer');
    }, within);
  }

  /** It's worth trying now: online again, or looked at again. */
  private wake(): void {
    if (this.closed) return;
    if (this.linkNow.state === 'on') return void (this.opts.comeBack!.idle?.() ? undefined : this.check(WAKE_PROBE_MS));
    // A try that began just now goes on; an older one may hang on a network that's gone.
    if (this.trying && Date.now() - this.trying.at < 2_000) return;
    this.tries = 0;
    this.attempt();
  }

  private dropped(socket: SocketLike, code: number, reason: string): void {
    if (this.closed || socket !== this.socket) return;
    if (!this.opts.comeBack) return this.ended(reason);
    if (this.linkNow.state === 'away') return;
    clearTimeout(this.probe);
    this.probe = undefined;
    clearTimeout(this.catchUp);
    this.catchUp = undefined;
    this.resyncing = false;
    const now = Date.now();
    // Signed out (4401), or turned away right after it came back: ask first, and not in a hurry.
    this.tries = code === SIGNED_OUT || now - this.joinedAt < SETTLED_MS ? this.tries + 1 : 0;
    this.setLink({ state: 'away', since: now, asOf: this.heardAt, trying: false });
    this.tellWaiting();
    this.later(code === SIGNED_OUT ? 0 : waitBefore(this.tries));
  }

  private later(ms: number): void {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.attempt(), ms);
  }

  private attempt(): void {
    clearTimeout(this.retry);
    this.sweep();
    const round = ++this.round;
    const old = this.trying;
    this.trying = { socket: undefined, at: Date.now() };
    old?.socket?.close();
    const away = this.linkNow.state === 'away' ? this.linkNow : undefined;
    if (away && !away.trying) this.setLink({ ...away, trying: true });
    const failed = (): void => {
      if (round !== this.round || this.closed) return;
      this.trying = undefined;
      const now = this.linkNow;
      if (now.state === 'away' && now.trying) this.setLink({ ...now, trying: false });
      this.later(waitBefore(++this.tries));
    };
    // The first try goes straight there; after one that failed, the daemon is asked whether this page is still let in.
    void (this.tries === 0 ? Promise.resolve(this.opts.url) : this.opts.comeBack!.again()).then((url) => {
      if (round === this.round && !this.closed) this.dial(url, round, failed);
    }, failed);
  }

  private dial(url: string, round: number, failed: () => void): void {
    const make = this.opts.connect ?? ((u: string) => new (globalThis as unknown as { WebSocket: new (u: string) => SocketLike }).WebSocket(u));
    let socket: SocketLike;
    try {
      socket = make(url);
    } catch {
      return failed();
    }
    this.trying = { socket, at: Date.now() };
    const early: string[] = [];
    let joined = false;
    const timer = setTimeout(() => {
      socket.close();
      failed();
    }, this.opts.timeoutMs ?? 10_000);
    socket.onopen = () => {
      const { comeBack, token, kind, version, caps } = this.opts;
      socket.send(encodeFrame({ t: 'hello', token, ipc: IPC_VERSION, kind, version, caps: Object.keys(caps ?? {}) as Cap[], resume: { screen: comeBack!.screen, ...(this.boot ? { boot: this.boot, seq: this.replica.seq } : {}), ...(this.page ? { page: this.page } : {}) } }));
    };
    socket.onmessage = (ev) => {
      if (round !== this.round || this.closed) return;
      const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
      if (joined) return this.receive(text);
      const frame = parseDaemonFrame(text);
      if (frame.t !== 'welcome' && frame.t !== 'resumed') return void early.push(text);
      clearTimeout(timer);
      joined = true;
      this.trying = undefined;
      this.rejoined(socket, frame);
      for (const e of early) this.receive(e);
    };
    socket.onclose = (ev) => {
      clearTimeout(timer);
      if (joined) this.dropped(socket, ev.code, ev.reason);
      else failed();
    };
    socket.onerror = () => undefined;
  }

  /** Attached again: what it missed first, then everything that lives on the socket, then what was asked meanwhile. */
  private rejoined(socket: SocketLike, frame: Extract<DaemonFrame, { t: 'welcome' | 'resumed' }>): void {
    const sameStart = frame.boot !== undefined && frame.boot === this.boot;
    const known = sameStart && frame.kept === true;
    this.socket = socket;
    this.clientId = frame.clientId;
    this.version = frame.version;
    this.clients = frame.clients;
    this.boot = frame.boot;
    this.page = frame.page;
    this.joinedAt = Date.now();
    this.heard();
    let behind = false;
    if (frame.t === 'welcome') this.replica.reset(frame.snapshot, frame.seq);
    else
      this.replica.batch(() => {
        for (const a of frame.actions) behind = this.replica.apply(a.seq, a.action) !== 'ok' || behind;
      });
    if (behind) this.resync();
    if (this.attention) this.send(this.attention);
    for (const t of this.terms.values()) t.attach(true);
    for (const p of this.phones.values()) p.watch();
    this.waitingReads.clear();
    for (const [id, call] of [...this.pending]) {
      const late = !stillWanted(call.method, Date.now() - call.at);
      // Pressed too long ago, and it never went out.
      if (late && !call.sent) {
        this.pending.delete(id);
        call.reject(new Error(TOO_LATE_WORDS));
        continue;
      }
      // It went out, and the daemon doesn't know this page's calls any more, or asking again would do it much later than
      // you pressed: it may have run. Only a question is asked again.
      if (call.sent && (late || (!known && !isRead(call.method)))) {
        this.pending.delete(id);
        if (isSend(call.method)) for (const l of [...this.unsentListeners]) l({ id: Number(id), method: call.method, args: call.args, at: call.at }, UNSURE_WORDS);
        call.reject(new Error(known ? LATE_UNSURE_WORDS : UNSURE_WORDS));
      } else this.sendCall(id, call);
    }
    this.setLink({ state: 'on' });
    this.tellWaiting();
  }

  /** What you pressed too long ago isn't done any more. */
  private sweep(): void {
    for (const [id, call] of [...this.pending]) {
      if (call.sent || stillWanted(call.method, Date.now() - call.at)) continue;
      this.pending.delete(id);
      call.reject(new Error(TOO_LATE_WORDS));
    }
  }

  private ended(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.round++;
    this.trying?.socket?.close();
    clearTimeout(this.retry);
    clearTimeout(this.probe);
    clearInterval(this.beat);
    this.offWake?.();
    clearTimeout(this.catchUp);
    for (const p of this.pending.values()) p.reject(new Error(reason));
    this.pending.clear();
    for (const t of this.terms.values()) t.status(false, { code: null });
    this.terms.clear();
    for (const l of [...this.closeListeners]) l(reason);
    this.store.close();
  }
}
