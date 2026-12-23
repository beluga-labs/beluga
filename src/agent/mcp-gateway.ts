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
  readonly program: { readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> };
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
  /** By the server's name in its agent's settings. The others stay with the agent. */
  readonly servers: Readonly<Record<string, ServedServer>>;
  close(): void;
}

export type OpenGateway = (run: GatewayRun, calls: PassedCalls) => Promise<MountedGateway | undefined>;

/** A tool as an agent's own copy of a server has it. */
export interface CopiedTool {
  readonly name: string;
  readonly inputSchema?: unknown;
}

interface Passed {
  readonly id: string;
  readonly name: string;
  readonly args: string;
  /** You're being asked: not yet. */
  readonly held: boolean;
  /** The arguments it ran with: the same id runs nothing else. */
  ran?: string;
}

/** An agent's word that a call goes ahead can come a moment after the call. */
const WAIT_MS = 3_000;

/**
 * The calls of a run that passed its approvals. The way to a served server is open to any program
 * that finds its key (Claude Code has it on its command line), so a call that isn't here is refused.
 */
export class PassedCalls {
  private readonly calls = new Map<string, Passed>();
  private readonly waiting = new Set<() => void>();

  constructor(
    /** Asks you about reading a resource that no approval was seen for, as when a message names it. */
    readonly mayRead: (server: string, uri: string) => Promise<boolean> = async () => false,
    private readonly waitMs = WAIT_MS,
  ) {}

  pass(id: string, name: string, args: unknown): void {
    this.calls.set(id, { id, name, args: canonical(args), held: false });
    this.tell();
  }

  /** You're asked about this call now: it waits for your answer. How to give it. */
  hold(name: string, args: unknown): (yes: boolean) => void {
    const key = canonical(args);
    const call = [...this.calls.values()].find((c) => c.name === name && c.args === key && !c.held && c.ran === undefined);
    if (!call) return () => undefined;
    this.calls.set(call.id, { ...call, held: true });
    return (yes) => {
      if (!this.calls.has(call.id)) return;
      if (yes) this.calls.set(call.id, call);
      else this.calls.delete(call.id);
      this.tell();
    };
  }

  /** It came back, or was refused. */
  drop(id: string): void {
    this.calls.delete(id);
  }

  /** Whether this call may run. `id`: the agent's own for it, when the call says it. */
  async may(server: string, tool: string, args: unknown, id?: string): Promise<boolean> {
    const name = toolName(normalizeServer(server), normalizeServer(tool));
    const until = Date.now() + this.waitMs;
    for (;;) {
      if (this.take(name, canonical(args), id)) return true;
      const left = until - Date.now();
      if (left <= 0) return false;
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          this.waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, left);
        this.waiting.add(done);
      });
    }
  }

  private take(name: string, args: string, id: string | undefined): boolean {
    // A hook of yours may change the arguments after Beluga saw them: with the call's own id, they needn't be the same.
    const call = id !== undefined ? this.calls.get(id) : [...this.calls.values()].find((c) => c.name === name && c.args === args);
    if (!call || call.name !== name || call.held || (call.ran !== undefined && call.ran !== args)) return false;
    call.ran = args;
    return true;
  }

  private tell(): void {
    for (const done of [...this.waiting]) done();
  }
}

/** The same value written one way, whatever the order of its keys. */
export function canonical(value: unknown): string {
  const sort = (v: unknown): unknown => (Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sort(x)])) : v);
  return JSON.stringify(sort(value ?? {}));
}
