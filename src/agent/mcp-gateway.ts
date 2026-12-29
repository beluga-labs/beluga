import { normalizeServer } from '../mcp-apps/domain/tool-name.js';
import { toolName } from './tool-kit.js';

/**
 * Your own MCP servers reached through Beluga (src/capabilities/gateway.ts): what a runtime gets
 * for a run of yours, and how it tells Beluga which calls were let through.
 */

/** One server of yours as this run reaches it, under the name you gave it: over HTTP on this computer, or as a program that relays to it. */
export interface ServedServer {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** For a server that is a program. */
  readonly program?: { readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> };
}

export interface GatewayRun {
  readonly runtime: 'claude' | 'codex';
  readonly cwd: string;
  /** What `${VAR}` stands for in your servers' settings. */
  readonly vars: NodeJS.ProcessEnv;
  /** What a server that is a program gets, as from its agent. */
  readonly env: NodeJS.ProcessEnv;
  /** Codex: your servers as its own config says them. */
  readonly entries?: readonly import('../capabilities/adapters/codex-servers.js').CodexServerEntry[];
}

export interface MountedGateway {
  /** By the server's name in its agent's settings, or a new name: a server that only another computer of yours has. The others stay with the agent. */
  readonly servers: Readonly<Record<string, ServedServer>>;
  /** An agent's process starts now, and its model runs nothing yet: the next session with each server is its own (see Relay). */
  agentStarts(): void;
  close(): void;
}

export type OpenGateway = (run: GatewayRun, calls: PassedCalls) => Promise<MountedGateway | undefined>;

/** A tool as an agent's own copy of a server has it. */
export interface CopiedTool {
  readonly name: string;
  readonly inputSchema?: unknown;
}

interface Passed {
  readonly name: string;
  readonly args: string;
  /** Ready to run, once. 'asked': you have the question before you. 'seen': its agent named it, and nothing let it through. */
  state: 'ready' | 'asked' | 'seen' | 'ran';
}

/** An agent's word that a call goes ahead can come a moment after the call. */
const WAIT_MS = 3_000;
/** Every agent's reading of a resource goes by Claude Code's name for it here. */
export const READ = 'ReadMcpResourceTool';
const READ_WAIT_MS = 500;

/**
 * The calls of a run that passed its approvals. Another program may find the key to a served server
 * (Claude Code has it on its command line), so what counts is this list: each call runs once, with the
 * arguments that were let through, and any other is refused, or asked about as what it is.
 */
export class PassedCalls {
  private readonly calls = new Map<string, Passed>();
  private readonly waiting = new Set<() => void>();

  constructor(
    /** Asks you, as for a call of the agent's own. */
    private readonly ask: (name: string, args: Record<string, unknown>) => Promise<boolean> = async () => false,
    private readonly waitMs = WAIT_MS,
  ) {}

  /** Let through, with these arguments. */
  pass(id: string, name: string, args: unknown): void {
    this.set(id, name, args, 'ready');
  }

  /** The agent means to make this call. Its own rules may still let it run, or ask you. */
  see(id: string, name: string, args: unknown): void {
    this.set(id, name, args, 'seen');
  }

  /** You're asked about this call now. How to give your answer. */
  hold(name: string, args: unknown): (yes: boolean) => void {
    const key = canonical(args);
    const call = [...this.calls.values()].find((c) => c.name === name && c.args === key && c.state === 'ready');
    if (call) call.state = 'asked';
    return (yes) => {
      if (!call || call.state !== 'asked') return;
      call.state = yes ? 'ready' : 'seen';
      this.tell();
    };
  }

  /** It came back, or was refused. */
  drop(id: string): void {
    this.calls.delete(id);
  }

  /**
   * Whether this call may run. `id`: the agent's own for it, when the call says it. `stranger`: it came
   * in a session that may not be the agent's, so its yes doesn't count: you're asked, about a call the agent did name.
   */
  async may(server: string, tool: string, args: unknown, id?: string, stranger = false): Promise<boolean> {
    const name = toolName(normalizeServer(server), normalizeServer(tool));
    if (stranger) return this.askAgain(name, args);
    const until = Date.now() + this.waitMs;
    for (;;) {
      if (this.take(name, canonical(args), id)) return true;
      // The agent did name this call. A hook of yours changed its arguments since, or it comes again: you decide on what it is now.
      const known = id === undefined ? undefined : this.calls.get(id);
      if (known?.name === name && known.state !== 'asked') return this.ask(name, record(args));
      const left = until - Date.now();
      if (left <= 0) return false;
      await this.news(left);
    }
  }

  /** Whether a resource may be read: the agent's tool for it passed, or you say so now (as when a message of yours names it). */
  async mayRead(server: string, uri: string, stranger = false): Promise<boolean> {
    const args = { server, uri };
    if (stranger) return this.ask(READ, args);
    const until = Date.now() + Math.min(READ_WAIT_MS, this.waitMs);
    while (!this.take(READ, canonical(args), undefined)) {
      const left = until - Date.now();
      if (left <= 0) return this.ask(READ, args);
      await this.news(left);
    }
    return true;
  }

  /** One yes is one run, whoever comes first: the agent's own call may have used it up while you were asked. */
  private async askAgain(name: string, args: unknown): Promise<boolean> {
    const key = canonical(args);
    // Also one that the agent's own rules let run: Beluga only saw it.
    const open = (c: Passed): boolean => c.state === 'ready' || c.state === 'seen';
    const named = (): Passed | undefined => [...this.calls.values()].find((c) => c.name === name && c.args === key && open(c));
    const until = Date.now() + this.waitMs;
    let call = named();
    while (!call) {
      const left = until - Date.now();
      if (left <= 0) return false;
      await this.news(left);
      call = named();
    }
    if (!(await this.ask(name, record(args))) || !open(call)) return false;
    call.state = 'ran';
    return true;
  }

  /** Until a call is let through, or this long. */
  private news(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.waiting.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiting.add(done);
    });
  }

  private take(name: string, args: string, id: string | undefined): boolean {
    const fits = (c: Passed | undefined): c is Passed => c?.name === name && c.args === args && c.state === 'ready';
    const call = id !== undefined ? this.calls.get(id) : [...this.calls.values()].find(fits);
    if (!fits(call)) return false;
    call.state = 'ran';
    return true;
  }

  private set(id: string, name: string, args: unknown, state: Passed['state']): void {
    this.calls.set(id, { name, args: canonical(args), state });
    this.tell();
  }

  private tell(): void {
    for (const done of [...this.waiting]) done();
  }
}

const record = (args: unknown): Record<string, unknown> => (args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {});

/** The same value written one way, whatever the order of its keys. */
export function canonical(value: unknown): string {
  const sort = (v: unknown): unknown => (Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sort(x)])) : v);
  return JSON.stringify(sort(value ?? {}));
}
