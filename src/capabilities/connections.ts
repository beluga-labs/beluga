import { allowsTool, type McpServer, sameServer } from './domain/server.js';
import { type OpenLink, ServerError, type ServerLink, type ServerTool, type ToolAnswer } from './ports/server-link.js';

/**
 * Beluga's own connections to your MCP servers. One opens at its first use and closes after some
 * idle time, what it offers stays known. A server that hangs, ends or isn't there fails within its
 * time, alone, and is tried again at the next call.
 */

export interface ConnectionTimes {
  /** A server gets this long to start and say its tools (its configuration can say another time). */
  readonly startMs: number;
  readonly callMs: number;
  readonly idleMs: number;
  /** A server that failed isn't tried again just to list its tools before this. A call always tries. */
  readonly retryMs: number;
}
const TIMES: ConnectionTimes = { startMs: 30_000, callMs: 5 * 60_000, idleMs: 5 * 60_000, retryMs: 60_000 };

export type ConnectionStatus = 'off' | 'idle' | 'starting' | 'connected' | 'needs-auth' | 'failed';

/** How a server is now, for a screen. */
export interface ConnectionState {
  readonly status: ConnectionStatus;
  readonly error?: string;
  /** The tools the owner lets be used, once it was connected to. */
  readonly tools?: readonly ServerTool[];
  readonly instructions?: string;
}

interface Known {
  readonly tools?: readonly ServerTool[];
  readonly instructions?: string;
  readonly problem?: ServerError;
  readonly at: number;
}

interface Held {
  readonly key: string;
  readonly abort: AbortController;
  readonly opened: Promise<ServerLink>;
  /** Connected, and its tools may still be on their way: there's something to end. */
  raw?: ServerLink;
  link?: ServerLink;
  users: number;
  /** No longer for new uses: it closes when its last one ends. */
  retired: boolean;
  closed: boolean;
  idle?: NodeJS.Timeout;
}

export class ServerConnections {
  private readonly held = new Map<string, Held>();
  /** Every connection not closed yet, the retired ones too. */
  private readonly live = new Set<Held>();
  private readonly known = new Map<string, Known>();
  private readonly listeners = new Set<() => void>();
  private readonly times: ConnectionTimes;
  private over = false;
  private readonly onExit = (): void => this.closeAll();

  constructor(
    private readonly open: OpenLink,
    private readonly opts: { readonly times?: Partial<ConnectionTimes>; readonly now?: () => number } = {},
  ) {
    this.times = { ...TIMES, ...opts.times };
    process.once('exit', this.onExit);
  }

  /** The tools of one server that the owner lets be used. Known ones come at once, without a connection. */
  async tools(server: McpServer): Promise<readonly ServerTool[]> {
    this.refuseOff(server);
    const key = sameServer(server);
    const known = this.known.get(key);
    if (!known?.tools) {
      if (known?.problem && this.now() - known.at < this.times.retryMs) throw known.problem;
      await this.use(server, async () => undefined);
    }
    return allowed(server, this.known.get(key)?.tools ?? []);
  }

  /**
   * All its tools, from a server that answers now: a connection already open is enough, else it's
   * tried. A program's are known once it ran: it has no sign-in that ends meanwhile.
   */
  async check(server: McpServer): Promise<readonly ServerTool[]> {
    this.refuseOff(server);
    const key = sameServer(server);
    const known = this.known.get(key);
    const settled = known?.tools && !known.problem && (server.reach.kind === 'stdio' || this.held.get(key)?.link);
    if (!settled) {
      if (known?.problem && this.now() - known.at < this.times.retryMs) throw known.problem;
      await this.use(server, async () => undefined);
    }
    return this.known.get(key)?.tools ?? [];
  }

  /** Call one tool. The caller's own rules on it (a permission check) come before this. */
  async call(server: McpServer, tool: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<ToolAnswer> {
    this.refuseOff(server);
    if (!allowsTool(server, tool)) throw new ServerError('excluded', `${tool} on ${server.label} is turned off in your settings.`);
    return this.use(server, async (link, held) => {
      const ms = server.callMs ?? this.times.callMs;
      const timeout = new ServerError('timeout', `${server.label} didn’t answer within ${inWords(ms)}.`);
      try {
        return await limited(ms, timeout, (s) => link.call(tool, args, s), signal);
      } catch (err) {
        // It hangs, or is gone: whoever calls next gets a new connection.
        if (!signal?.aborted) this.retire(held);
        if (err instanceof ServerError && err.problem === 'needs-auth') this.failed(held.key, err);
        throw err;
      }
    });
  }

  /** An agent found out what this server refuses now: it shows here too. */
  found(server: McpServer, problem: ServerError): void {
    if (this.over || problem.problem !== 'needs-auth') return;
    const key = sameServer(server);
    const held = this.held.get(key);
    if (held) this.retire(held);
    this.failed(key, problem);
  }

  /** What went wrong last, also while it's tried again. */
  problem(server: McpServer): ServerError | undefined {
    return this.known.get(sameServer(server))?.problem;
  }

  /** Every tool it said it has, also those left out in your settings. */
  listed(server: McpServer): readonly ServerTool[] | undefined {
    return this.known.get(sameServer(server))?.tools;
  }

  state(server: McpServer): ConnectionState {
    if (server.off) return { status: 'off' };
    const key = sameServer(server);
    const held = this.held.get(key);
    const known = this.known.get(key);
    const tools = known?.tools && { tools: allowed(server, known.tools), ...(known.instructions ? { instructions: known.instructions } : {}) };
    if (held) return { status: held.link ? 'connected' : 'starting', ...tools };
    if (known?.problem) return { status: known.problem.problem === 'needs-auth' ? 'needs-auth' : 'failed', error: known.problem.message, ...tools };
    return { status: 'idle', ...tools };
  }

  /** Told each time a server's state or tools change. Returns how to stop. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Close this server's connection and forget what went wrong: its sign-in changed. */
  reset(server: McpServer): void {
    const key = sameServer(server);
    const held = this.held.get(key);
    if (held) this.retire(held);
    this.known.delete(key);
    this.changed();
  }

  /** End every connection now, for good, with every process they started. */
  closeAll(): void {
    this.over = true;
    process.off('exit', this.onExit);
    for (const held of [...this.live]) {
      held.closed = true;
      clearTimeout(held.idle);
      held.abort.abort(new ServerError('off', 'Beluga’s own connections are turned off.'));
      held.raw?.kill();
    }
    this.live.clear();
    this.held.clear();
    this.listeners.clear();
  }

  private refuseOff(server: McpServer): void {
    if (this.over) throw new ServerError('off', 'Beluga’s own connections are turned off.');
    if (server.off) throw new ServerError('off', `${server.label} is turned off in your settings.`);
  }

  private async use<T>(server: McpServer, work: (link: ServerLink, held: Held) => Promise<T>): Promise<T> {
    const key = sameServer(server);
    const held = this.held.get(key) ?? this.connect(key, server);
    held.users++;
    clearTimeout(held.idle);
    try {
      return await work(await held.opened, held);
    } finally {
      held.users--;
      if (held.users === 0) {
        if (held.retired) this.close(held);
        else held.idle = setTimeout(() => this.retire(held), this.times.idleMs).unref();
      }
    }
  }

  private connect(key: string, server: McpServer): Held {
    const ms = server.startMs ?? this.times.startMs;
    const late = new ServerError('timeout', `${server.label} didn’t start within ${inWords(ms)}.`);
    const abort = new AbortController();
    const held: Held = { key, abort, opened: Promise.resolve().then(() => limited(ms, late, (signal) => this.start(held, server, signal), abort.signal)), users: 0, retired: false, closed: false };
    this.held.set(key, held);
    this.live.add(held);
    held.opened.catch((err: unknown) => {
      if (this.over) return;
      // Closed on purpose while it started (its sign-in changed): nothing went wrong.
      if (!held.closed) this.failed(key, err instanceof ServerError ? err : new ServerError('failed', err instanceof Error ? err.message : String(err)));
      this.retire(held);
      this.close(held);
    });
    this.changed();
    return held;
  }

  /** Open it and learn its tools, so whoever waits for it knows both. */
  private async start(held: Held, server: McpServer, signal: AbortSignal): Promise<ServerLink> {
    // The change that comes while its tools are read: read them again after.
    let reading: Promise<void> | undefined;
    let again = false;
    const read = async (link: ServerLink, within: AbortSignal): Promise<void> => {
      do {
        again = false;
        const tools = await link.tools(within);
        if (!held.closed) this.known.set(held.key, { tools, ...(link.instructions ? { instructions: link.instructions } : {}), at: this.now() });
      } while (again);
    };
    const refresh = (): void => {
      again = true;
      if (!held.link || reading) return;
      const link = held.link;
      reading = limited(this.times.startMs, new Error('too slow'), (s) => read(link, s), held.abort.signal)
        .catch(() => undefined)
        .finally(() => {
          reading = undefined;
          this.changed();
        });
    };
    const link = await this.open(server, { toolsChanged: refresh, closed: () => this.retire(held) }, signal);
    held.raw = link;
    try {
      // Too late: whoever asked is gone.
      signal.throwIfAborted();
      await read(link, signal);
    } catch (err) {
      link.kill();
      throw err;
    }
    held.link = link;
    this.changed();
    return link;
  }

  private failed(key: string, problem: ServerError): void {
    this.known.set(key, { ...this.known.get(key), problem, at: this.now() });
    this.changed();
  }

  private retire(held: Held): void {
    held.retired = true;
    clearTimeout(held.idle);
    if (this.held.get(held.key) === held) {
      this.held.delete(held.key);
      this.changed();
    }
    if (held.users === 0) this.close(held);
  }

  private close(held: Held): void {
    if (held.closed) return;
    held.closed = true;
    if (!held.link) {
      held.abort.abort();
      this.live.delete(held);
      return;
    }
    // Still in `live` until it has ended: Beluga stopping meanwhile ends it at once.
    void held.link.close().catch(() => undefined).finally(() => this.live.delete(held));
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }
}

const allowed = (server: McpServer, tools: readonly ServerTool[]): readonly ServerTool[] => tools.filter((t) => allowsTool(server, t.name));
const inWords = (ms: number): string => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`);

/** Work with a time limit, and the caller's signal if any. It ends with `late`, or the caller's reason, even when the work ignores its signal. */
async function limited<T>(ms: number, late: Error, work: (signal: AbortSignal) => Promise<T>, outer?: AbortSignal): Promise<T> {
  const inner = new AbortController();
  const stop = (): void => inner.abort(outer?.reason);
  if (outer?.aborted) stop();
  outer?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => inner.abort(late), ms);
  const ended = new Promise<never>((_, reject) => {
    const fail = (): void => reject(inner.signal.reason);
    if (inner.signal.aborted) fail();
    else inner.signal.addEventListener('abort', fail, { once: true });
  });
  ended.catch(() => undefined);
  try {
    return await Promise.race([work(inner.signal), ended]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', stop);
  }
}
