import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import type { MountedGateway } from '../../mcp-gateway.js';
import { neverCached } from './discovery-cache.js';

/** How a server is reached. The rest of its settings (its time limit, its tools' policies) stays. */
const REACH = new Set(['type', 'command', 'args', 'env', 'url', 'headers', 'headersHelper', 'oauth']);

/**
 * Your servers with the ones Beluga serves in place of their own entry, under the same name. Never as
 * an in-process server: Claude Code would load its own copy of an in-process one too, and
 * mix their tools.
 */
export function throughGateway(own: Readonly<Record<string, McpServerConfig>>, gateway: Pick<MountedGateway, 'servers'> | undefined): Record<string, McpServerConfig> {
  const served = neverCached(Object.fromEntries(Object.entries(gateway?.servers ?? {}).map(([name, { url, headers }]) => [name, { type: 'http', url, headers: { ...headers } }])));
  // Those of your other computers, which Claude Code here doesn't have.
  const more = Object.entries(served).filter(([name]) => !Object.hasOwn(own, name));
  return Object.fromEntries([
    ...more,
    ...Object.entries(own).map(([name, config]): [string, McpServerConfig] => {
      const ours = served[name];
      if (!ours) return [name, config];
      const rest = Object.fromEntries(Object.entries(config).filter(([key]) => !REACH.has(key)));
      return [name, { ...rest, ...ours } as McpServerConfig];
    }),
  ]);
}
