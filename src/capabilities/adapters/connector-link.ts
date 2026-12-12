import type { CatalogTool } from '../../mcp-apps/ports/tool-catalog.js';
import type { AppToolResult } from '../../shared/mcp-apps.js';
import { type OpenLink, ServerError } from '../ports/server-link.js';

/**
 * A claude.ai connector, through an idle Claude Code session (claude/mcp-connect.ts): Claude Code
 * keeps its sign-in. It says a tool's name and marks, not its description or schema.
 */
export interface Connector {
  readonly name: string;
  readonly status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled';
  readonly error?: string;
  /** How Claude Code reaches it: what keeps it in a run that loads no other server. */
  readonly config?: Readonly<Record<string, unknown>>;
  readonly tools: readonly (CatalogTool & { readonly description?: string; readonly inputSchema?: Readonly<Record<string, unknown>> })[];
}

export interface ConnectorAgent {
  readonly list: () => Promise<readonly Connector[]>;
  readonly call: (server: string, tool: string, args: Readonly<Record<string, unknown>>) => Promise<AppToolResult>;
}

export function connectorLinks(agent: ConnectorAgent): OpenLink {
  return async (server) => {
    const one = async (): Promise<Connector> => {
      const found = (await agent.list()).find((c) => c.name === server.name);
      if (!found) throw new ServerError('failed', `Claude Code didn’t list ${server.label}. Check that it’s connected on claude.ai.`);
      if (found.status === 'needs-auth') throw new ServerError('needs-auth', 'It needs you to sign in on claude.ai.');
      if (found.status !== 'connected') throw new ServerError('failed', found.error ?? 'Claude Code couldn’t connect to it.');
      return found;
    };
    await one();
    return {
      tools: async () => (await one()).tools.map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}), ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}), ...(t._meta ? { _meta: t._meta } : {}), ...(t.annotations ? { annotations: { readOnlyHint: t.annotations.readOnlyHint ?? t.annotations.readOnly ?? false, ...(t.annotations.destructive !== undefined ? { destructiveHint: t.annotations.destructive } : {}), ...(t.annotations.openWorld !== undefined ? { openWorldHint: t.annotations.openWorld } : {}) } } : {}) })),
      call: (tool, args) => agent.call(server.name, tool, args),
      // The session behind it is Claude's adapter's: it closes when idle, and when Beluga stops.
      close: async () => undefined,
      kill: () => undefined,
    };
  };
}
