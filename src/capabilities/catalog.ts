import { z } from 'zod';
import type { ToolSuite } from '../agent/tool-kit.js';
import type { ConnectionState, ServerConnections } from './connections.js';
import { fold, serverKey } from './domain/capability.js';
import { type CatalogServer, type KnownAccount, mergeServers, mergeSkills, type ServerSource } from './domain/catalog.js';
import { isOwnRun, type RunFor } from './domain/own-run.js';
import type { McpServer } from './domain/server.js';
import type { SkillSetup } from './domain/setup.js';
import type { ServerTool, ToolAnswer } from './ports/server-link.js';

/**
 * The one list search and calls work from: the tools of your MCP servers, your skills, and the
 * Beluga tools of the run that asks. Your servers and skills are shared by your own runs in a
 * project. No one else's run gets a catalog. Built-in agent tools and your Chrome aren't in it.
 */

export interface CatalogEntry {
  /** `mcp:<server>/<tool>`, `skill:<name>` or `beluga:<server>/<tool>`. One entry each. */
  readonly id: string;
  readonly kind: 'mcp' | 'skill' | 'beluga';
  readonly name: string;
  /** A skill's other name, where its SKILL.md gives itself one. */
  readonly also?: string;
  readonly description: string;
  /** The server's name in the catalog. */
  readonly server?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly annotations?: ServerTool['annotations'];
  /** A skill's SKILL.md. */
  readonly file?: string;
}

/** A server of the catalog, with what it says about itself: shown with a search's results, as it's no longer in the context. */
export interface ServerInCatalog {
  readonly name: string;
  readonly instructions?: string;
}

export interface CatalogSources {
  /** Every copy your agents have for this project's folder; unset: only what is yours everywhere. `fresh`: ask them again. */
  readonly servers: (folder: string | undefined, fresh?: boolean) => Promise<readonly McpServer[]>;
  readonly skills: (folder: string | undefined) => Promise<readonly SkillSetup[]>;
  readonly accounts: (url: string) => readonly KnownAccount[];
}

/** The run that asks: who it's for, and its project's folder. */
export interface CatalogRun extends RunFor {
  readonly folder?: string;
}

export interface Connection extends CatalogServer {
  readonly state: ConnectionState;
}

/** A catalog waits this long for servers that still start. The next one has them. */
const WAIT_MS = 10_000;

export class CapabilityCatalog {
  constructor(
    private readonly sources: CatalogSources,
    private readonly connections: ServerConnections,
    private readonly opts: { readonly waitMs?: number } = {},
  ) {}

  /** The list for one of your own runs. `suites`: the Beluga tools that run has (agent/run-tools.ts). Throws for anyone else's run. */
  async forRun(run: CatalogRun, suites: Readonly<Record<string, ToolSuite>>): Promise<RunCatalog> {
    if (!isOwnRun(run)) throw new Error('Only your own runs can use your servers and skills.');
    const [servers, skills] = await Promise.all([this.sources.servers(run.folder), this.sources.skills(run.folder)]);
    const merged = mergeServers(servers, this.sources.accounts).filter((s) => !s.server.off);
    await this.warm(merged);
    return new RunCatalog(merged, mergeSkills(skills), suites, this.connections);
  }

  /** Each server of these projects and yours, once, with how Beluga's connection to it is. `fresh`: look again at your agents' settings. */
  async servers(folders: readonly string[], fresh?: boolean): Promise<Connection[]> {
    const lists = await Promise.all([undefined, ...folders].map((f) => this.sources.servers(f, fresh)));
    return mergeServers(lists.flat(), this.sources.accounts).map((s) => ({ ...s, sources: distinct(s.sources), state: this.connections.state(s.server) }));
  }

  /** Connect to each server not known yet, so its tools are. A server that fails or is slow keeps no one waiting. */
  async warm(servers: readonly CatalogServer[]): Promise<void> {
    const all = Promise.allSettled(servers.map((s) => this.connections.tools(s.server)));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([all, new Promise((resolve) => (timer = setTimeout(resolve, this.opts.waitMs ?? WAIT_MS)))]);
    clearTimeout(timer);
  }
}

/** One run's catalog. Its tools are read when asked, so a change a server makes shows. */
export class RunCatalog {
  private readonly own: readonly CatalogEntry[];

  constructor(
    private readonly list: readonly CatalogServer[],
    skills: readonly SkillSetup[],
    suites: Readonly<Record<string, ToolSuite>>,
    private readonly connections: ServerConnections,
  ) {
    this.own = [...skills.map(skillEntry), ...Object.entries(suites).flatMap(([server, suite]) => suite.tools.map((t) => belugaEntry(server, t)))];
  }

  entries(): CatalogEntry[] {
    return [...this.tools().map((t) => t.entry), ...this.own];
  }

  entry(id: string): CatalogEntry | undefined {
    return this.entries().find((e) => e.id === id);
  }

  /** The entries a used capability stands for (domain/capability.ts): the agent's name for a server may not be the catalog's, and each account is an entry of its own. */
  idsOf(capability: string): string[] {
    const [, server, tool] = /^mcp:([^/]+)\/(.+)$/.exec(capability) ?? [];
    if (!server) return this.own.filter((e) => e.id === capability || (e.also !== undefined && `skill:${fold(e.also)}` === capability)).map((e) => e.id);
    const named = (s: CatalogServer): boolean => fold(s.name) === server || s.sources.some((from) => serverKey(from.name) === server);
    return this.tools().flatMap((t) => (fold(t.entry.name) === tool && named(t.from) ? [t.entry.id] : []));
  }

  /** Servers here whose tools aren't known, as they don't connect (one that only waits for a sign-in isn't). */
  get missing(): string[] {
    return this.list.filter((s) => {
      const { status, tools } = this.connections.state(s.server);
      return !tools && (status === 'failed' || status === 'starting');
    }).map((s) => s.name);
  }

  /** A server here still starts: its tools come later. */
  get starting(): boolean {
    return this.list.some((s) => this.connections.state(s.server).status === 'starting');
  }

  servers(): ServerInCatalog[] {
    return this.list.map((s) => {
      const { instructions } = this.connections.state(s.server);
      return { name: s.name, ...(instructions ? { instructions } : {}) };
    });
  }

  /** Call a server's tool by its entry. The permission check of the real tool comes before this (the caller's). */
  async call(id: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<ToolAnswer> {
    const found = this.tools().find((t) => t.entry.id === id);
    if (!found) throw new Error(`There is no tool ${id} on your servers.`);
    return this.connections.call(found.server, found.entry.name, args, signal);
  }

  private tools(): Array<{ readonly entry: CatalogEntry; readonly server: McpServer; readonly from: CatalogServer }> {
    const ids = new Set<string>();
    return this.list.flatMap((from) => {
      const { name, server } = from;
      return (this.connections.state(server).tools ?? []).map((t) => {
        const base = `mcp:${fold(name)}/${fold(t.name)}`;
        let id = base;
        for (let n = 2; ids.has(id); n++) id = `${base}~${n}`;
        ids.add(id);
        return { server, from, entry: { id, kind: 'mcp' as const, name: t.name, description: t.description ?? t.title ?? '', server: name, ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}), ...(t.annotations ? { annotations: t.annotations } : {}) } };
      });
    });
  }
}

const skillEntry = (s: SkillSetup): CatalogEntry => ({ id: `skill:${fold(s.name)}`, kind: 'skill', name: s.name, ...(s.also ? { also: s.also } : {}), description: s.description ?? '', ...(s.file ? { file: s.file } : {}) });

function belugaEntry(server: string, t: ToolSuite['tools'][number]): CatalogEntry {
  const { $schema: _schema, ...inputSchema } = z.toJSONSchema(z.object(t.inputSchema), { io: 'input', unrepresentable: 'any' });
  return { id: `beluga:${fold(server)}/${fold(t.name)}`, kind: 'beluga', name: t.name, description: t.description, server, inputSchema, ...(t.annotations ? { annotations: t.annotations } : {}) };
}

/** Yours everywhere comes again with each project: said once. */
function distinct(sources: readonly ServerSource[]): ServerSource[] {
  const seen = new Set<string>();
  return sources.filter((s) => {
    const key = JSON.stringify([s.runtime, s.name, s.from, s.where, s.off]);
    return !seen.has(key) && Boolean(seen.add(key));
  });
}
