import type { AgentRunInput } from '../../types.js';
import { ownerMcpEntries } from './owner-mcp.js';

/**
 * A member's turn on a factory (AgentRunInput.toolsHere): Claude Code there is the factory's, and it
 * starts by itself the MCP servers it was set up with (its settings' plugins, its own .claude.json) and
 * its account's connectors. Those are the factory's own, so they stay out: by name in the settings over
 * its own, as `strictMcpConfig` would take the member's own connectors along (tried on 2.1.316).
 */

type Turn = Pick<AgentRunInput, 'toolsHere' | 'env'>;

/** The settings that leave them out; undefined: not such a turn. A name of the member's own stays: it is theirs that is mounted. */
export function factoryOwnDenied(input: Turn, cwd: string, env: NodeJS.ProcessEnv = process.env, home?: string): { readonly deniedMcpServers: ReadonlyArray<{ readonly serverName: string }> } | undefined {
  const { toolsHere } = input;
  if (!toolsHere?.member) return undefined;
  const names = new Set(ownerMcpEntries([cwd], env, home).map((e) => e.name));
  return { deniedMcpServers: [...names].filter((n) => !Object.hasOwn(toolsHere.servers, n)).map((serverName) => ({ serverName })) };
}

/** On the factory's own account, its claude.ai connectors are off for them; on their own account, theirs come. */
export const accountToolsOff = (input: Turn, ownAccount: boolean): Readonly<Record<string, string>> | undefined => (input.toolsHere?.member && !ownAccount ? { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } : undefined);
