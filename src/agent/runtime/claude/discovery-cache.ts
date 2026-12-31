import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';

/**
 * Claude Code's cache of what your web MCP servers offer. Each turn is a new Claude Code, and without it
 * each one connects to every server and downloads its tools again. Claude Code keys an entry by the
 * server's settings, its sign-in and your account, so a change to one of them asks the server anew.
 */

/** One failed refresh on a bad connection doesn't discard a list (Claude Code's default: 1). */
const CACHE_ON = { MCP_DISCOVERY_CACHE: '1', MCP_DISCOVERY_CACHE_STRIKES: '3' };

/** For a session that asks how a server is, or signs in to it: Claude Code says 'pending' of a cached one until its first call. */
export const DISCOVERY_CACHE_OFF: Readonly<Record<string, string>> = { MCP_DISCOVERY_CACHE: '0' };

/** Lists from before count as expired (after a second, the shortest it takes): Claude Code connects at the start, and keeps new ones for the next turn. */
const EXPIRED = { MCP_DISCOVERY_CACHE_MAX_STALE_S: '1' };

/**
 * The launch environment, or the daemon's own when the run inherits it, with the cache on. What you set in the
 * environment stays, also for a run that gets a scrubbed one. `fresh`: connect to every server first (server-instructions.ts).
 */
export function withDiscoveryCache(launchEnv: Readonly<Record<string, string>> | undefined, { fresh }: { readonly fresh: boolean }, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const base = launchEnv ?? env;
  return { ...base, ...Object.fromEntries(Object.entries({ ...CACHE_ON, ...(fresh ? EXPIRED : {}) }).map(([name, on]) => [name, base[name] ?? env[name] ?? on])) } as Record<string, string>;
}

/** You turned it off in the environment: each turn connects by itself. One in your Claude Code settings only Claude Code sees. */
export function discoveryCacheOff(launchEnv: Readonly<Record<string, string>> | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  return ['0', 'false', 'no', 'off'].includes((launchEnv?.MCP_DISCOVERY_CACHE ?? env.MCP_DISCOVERY_CACHE ?? '').trim().toLowerCase());
}

/** Servers that Beluga serves on this computer, for one run: their tools are that run's, and their address is new each time. */
export function neverCached(servers: Readonly<Record<string, McpServerConfig>> = {}): Record<string, McpServerConfig> {
  return Object.fromEntries(Object.entries(servers).map(([name, config]) => [name, config.type === 'http' ? ({ ...config, discoveryCache: false } as McpServerConfig) : config]));
}
