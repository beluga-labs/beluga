import { createHash } from 'node:crypto';
import type { McpServerConfig, McpServerStatus } from '@anthropic-ai/claude-agent-sdk';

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
 * environment stays, also for a run that gets a scrubbed one. `fresh`: connect to every server first (HeardServers).
 */
export function withDiscoveryCache(launchEnv: Readonly<Record<string, string>> | undefined, { fresh }: { readonly fresh: boolean }, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const base = launchEnv ?? env;
  return { ...base, ...Object.fromEntries(Object.entries({ ...CACHE_ON, ...(fresh ? EXPIRED : {}) }).map(([name, on]) => [name, base[name] ?? env[name] ?? on])) } as Record<string, string>;
}

/** Servers that Beluga serves on this computer, for one run: their tools are that run's, and their address is new each time. */
export function neverCached(servers: Readonly<Record<string, McpServerConfig>> = {}): Record<string, McpServerConfig> {
  return Object.fromEntries(Object.entries(servers).map(([name, config]) => [name, config.type === 'http' ? ({ ...config, discoveryCache: false } as McpServerConfig) : config]));
}

type Servers = Readonly<Record<string, McpServerConfig>>;
type Seen = Pick<McpServerStatus, 'name' | 'status'>;

/**
 * Which of your web servers' instructions (how to use it) each chat has. A server gives them only when Claude Code
 * connects, never from the cache. The chat's history keeps them until it is compacted, or until a turn without the
 * server, when Claude Code tells the model they no longer apply. So a turn connects when its chat lacks those of one.
 */
export class HeardServers {
  private readonly chats = new Map<string, ReadonlySet<string>>();
  /** Didn't connect when last tried: Claude Code has no list of theirs, and tries them on each turn anyway. */
  private readonly unreachable = new Set<string>();

  /** `chat`: the session a turn goes on from. One not known here (Beluga started since, or it was made elsewhere) has none. */
  mustConnect(chat: string | undefined, servers: Servers): boolean {
    const has = chat === undefined ? undefined : this.chats.get(chat);
    return !has || webKeys(servers).some(([, key]) => !has.has(key) && !this.unreachable.has(key));
  }

  /**
   * How a turn's servers are before a request to the model. `from`: the session it goes on from (another one, for a
   * fork). `connects`: what mustConnect said for this turn. → whether one is still starting.
   */
  saw(chat: string, from: string | undefined, servers: Servers, connects: boolean, seen: readonly Seen[]): boolean {
    const had = this.chats.get(chat) ?? (from === undefined ? undefined : this.chats.get(from));
    const has = new Set<string>();
    let starting = false;
    for (const [name, key] of webKeys(servers)) {
      const status = seen.find((s) => s.name === name)?.status;
      if (status === 'connected') {
        has.add(key);
        this.unreachable.delete(key);
      } else if (status === 'pending') {
        // A cached one, whose instructions the chat has, or one that is still starting.
        if (had?.has(key)) has.add(key);
        else starting ||= !this.unreachable.has(key);
      } else if (connects || !had?.has(key)) this.unreachable.add(key);
    }
    this.chats.set(chat, has);
    return starting;
  }

  compacted(chat: string): void {
    this.chats.delete(chat);
  }
}

/** Each web server by its name and settings: another address under the same name is another server. */
function webKeys(servers: Servers): Array<readonly [name: string, key: string]> {
  return Object.entries(servers).flatMap(([name, config]) => ('url' in config ? [[name, createHash('sha256').update(JSON.stringify([name, config])).digest('hex')] as const] : []));
}
