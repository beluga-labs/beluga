import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import type { MountedGateway } from '../../mcp-gateway.js';

/** How a server is reached. The rest of its settings (its time limit, its tools' policies) stays. */
const REACH = new Set(['type', 'command', 'args', 'env', 'url', 'headers', 'headersHelper', 'oauth']);

/**
 * Your servers with the ones Beluga serves in place of their own entry, under the same name. Never as
 * an in-process server: Claude Code would load its own copy of an in-process one too, and
 * mix their tools.
 */
export function throughGateway(own: Readonly<Record<string, McpServerConfig>>, gateway: Pick<MountedGateway, 'servers'> | undefined): Record<string, McpServerConfig> {
  return Object.fromEntries(
    Object.entries(own).map(([name, config]) => {
      const served = gateway?.servers[name];
      if (!served) return [name, config];
      const rest = Object.fromEntries(Object.entries(config).filter(([key]) => !REACH.has(key)));
      // Each stays the kind it was: Claude Code gives a program and an address other times.
      if ('command' in config && served.program) return [name, { ...rest, type: 'stdio', command: served.program.command, args: [...served.program.args], env: { ...served.program.env } } as McpServerConfig];
      return [name, { ...rest, type: 'http', url: served.url, headers: { ...served.headers } } as McpServerConfig];
    }),
  );
}
