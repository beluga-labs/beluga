import type { McpServer } from '../domain/server.js';

/** One open connection to an MCP server, however it is reached. */

export interface ServerTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean; readonly openWorldHint?: boolean };
  /** What a server adds for its host: the tool's app, and who may call it (src/mcp-apps). */
  readonly _meta?: Readonly<Record<string, unknown>>;
}

/** A tool's answer as MCP defines it: `isError` is the tool's own failure, not the connection's. */
export interface ToolAnswer {
  readonly content: ReadonlyArray<{ readonly type: string; readonly [key: string]: unknown }>;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface ServerLink {
  readonly instructions?: string;
  tools(signal: AbortSignal): Promise<readonly ServerTool[]>;
  call(tool: string, args: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<ToolAnswer>;
  /** End it, letting the server finish what it can. */
  close(): Promise<void>;
  /** End it now, with every process it started (Beluga is going away). Never waits, never throws. */
  kill(): void;
}

export interface LinkEvents {
  /** The server says its tools changed. */
  readonly toolsChanged: () => void;
  /** It ended by itself. */
  readonly closed: () => void;
}

/** Open a connection. An aborted signal stops the attempt and everything it started, at once. */
export type OpenLink = (server: McpServer, events: LinkEvents, signal: AbortSignal) => Promise<ServerLink>;

export type ServerProblem = 'off' | 'excluded' | 'needs-auth' | 'failed' | 'timeout';

/** Why a server can't be used, in words the owner can read. Never holds a key. */
export class ServerError extends Error {
  constructor(
    readonly problem: ServerProblem,
    message: string,
  ) {
    super(message);
    this.name = 'ServerError';
  }
}
