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
 * Which of your web servers each chat heard from. A server says how to use it (its instructions) only when Claude
 * Code connects, never from the cache, and the chat's history has it from then on, until it is compacted. So a turn
 * connects when its chat didn't hear from one of them yet: a new chat, a server you added since, one that was down.
 */
export class HeardServers {
  private readonly chats = new Map<string, ReadonlySet<string>>();
  /** Down, or waiting for your sign-in, when last tried: Claude Code has no list of theirs, and tries them on each turn anyway. */
  private readonly unreachable = new Set<string>();

  /** `chat`: the session a turn goes on from. One not known here (Beluga started since, or it was made elsewhere) didn't hear from any. */
  mustConnect(chat: string | undefined, servers: Servers): boolean {
    const heard = chat === undefined ? undefined : this.chats.get(chat);
    return !heard || webKeys(servers).some(([, key]) => !heard.has(key) && !this.unreachable.has(key));
  }

  /** How the servers are before a request to the model. `from`: the session it goes on from (another one, for a fork). → whether one is still starting. */
  saw(chat: string, from: string | undefined, servers: Servers, seen: readonly Seen[]): boolean {
    const heard = new Set([...(this.chats.get(chat) ?? []), ...((from !== undefined && this.chats.get(from)) || [])]);
    const keys = webKeys(servers);
    for (const [name, key] of keys) {
      const status = seen.find((s) => s.name === name)?.status;
      if (status === 'connected') {
        heard.add(key);
        this.unreachable.delete(key);
      } else if (status === 'failed' || status === 'needs-auth') this.unreachable.add(key);
    }
    this.chats.set(chat, heard);
    return keys.some(([, key]) => !heard.has(key) && !this.unreachable.has(key));
  }

  compacted(chat: string): void {
    this.chats.delete(chat);
  }
}

/** Each web server by its name and settings: another address under the same name is another server. */
function webKeys(servers: Servers): Array<readonly [name: string, key: string]> {
  return Object.entries(servers).flatMap(([name, config]) => (config.type === 'http' || config.type === 'sse' ? [[name, createHash('sha256').update(JSON.stringify([name, config])).digest('hex')] as const] : []));
}
