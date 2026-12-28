import type { ConnectionState, ServerConnections } from './connections.js';
import { type CatalogServer, type KnownAccount, mergeServers, type ServerSource } from './domain/catalog.js';
import type { McpServer } from './domain/server.js';

/** Your MCP servers, each one once whichever agents have it, and how Beluga's connection to it is (Settings). */

export interface CatalogSources {
  /** Every copy your agents have for this project's folder; unset: only what is yours everywhere. `fresh`: ask them again. */
  readonly servers: (folder: string | undefined, fresh?: boolean) => Promise<readonly McpServer[]>;
  readonly accounts: (url: string) => readonly KnownAccount[];
}

export interface Connection extends CatalogServer {
  readonly state: ConnectionState;
}

export class ServerCatalog {
  constructor(
    private readonly sources: CatalogSources,
    private readonly connections: ServerConnections,
  ) {}

  /** Each server of these projects and yours, once, with how Beluga's connection to it is. `fresh`: look again at your agents' settings. */
  async servers(folders: readonly string[], fresh?: boolean): Promise<Connection[]> {
    const lists = await Promise.all([undefined, ...folders].map((f) => this.sources.servers(f, fresh)));
    return mergeServers(lists.flat(), this.sources.accounts).map((s) => ({ ...s, sources: distinct(s.sources), state: this.connections.state(s.server) }));
  }

  /** Connect to each server not known yet, so its tools are. One that fails keeps no other waiting. */
  async warm(servers: readonly CatalogServer[]): Promise<void> {
    await Promise.allSettled(servers.map((s) => this.connections.tools(s.server)));
  }
}

/** Yours everywhere comes again with each project: said once. */
function distinct(sources: readonly ServerSource[]): ServerSource[] {
  const seen = new Set<string>();
  return sources.filter((s) => {
    const key = JSON.stringify([s.runtime, s.name, s.from, s.where, s.off]);
    return !seen.has(key) && Boolean(seen.add(key));
  });
}
