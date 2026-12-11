import { z } from 'zod';
import type { AgentLimits, OtherCopy, StandsIn } from '../agent/types.js';
import { type ToolSuite, toolName } from '../agent/tool-kit.js';
import type { SkillSource } from '../core/claude-code/skill-path.js';
import { normalizeServer } from '../mcp-apps/domain/tool-name.js';
import { toolVisibility } from '../mcp-apps/domain/ui-meta.js';
import type { ConnectionState, ServerConnections } from './connections.js';
import { fold, serverKey } from './domain/capability.js';
import { type CatalogServer, type KnownAccount, mergeServers, mergeSkills, type ServerSource } from './domain/catalog.js';
import { isOwnRun, type RunFor } from './domain/own-run.js';
import { codexAsks, NO_RULES, type PermissionRules, type Rule, ruleOnSkill, ruleOnTool } from './domain/owner-rules.js';
import { type McpServer, sameServer } from './domain/server.js';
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
  readonly source?: SkillSource;
}

/** A server of the catalog, with what it says about itself: shown with a search's results, as it's no longer in the context. */
export interface ServerInCatalog {
  readonly name: string;
  readonly instructions?: string;
}

export interface CatalogSources {
  /** Every copy your agents have for this project's folder; unset: only what is yours everywhere. `fresh`: ask them again. */
  readonly servers: (folder: string | undefined, fresh?: boolean) => Promise<readonly McpServer[]>;
  /** `at`: the folder the run works in, when it's a worktree with skills of its own. */
  readonly skills: (folder: string | undefined, at?: string) => Promise<readonly SkillSetup[]>;
  /** Folders of skills that aren't in there, and why, in words. */
  readonly skillsLeftOut?: (folder: string | undefined, at?: string) => Promise<readonly string[]>;
  readonly accounts: (url: string) => readonly KnownAccount[];
  /** The name of every server Claude Code has for you, in any project, on or off. */
  readonly names?: (folder: string | undefined) => readonly string[];
  /** Claude Code's permission rules: yours and your administrator's. */
  readonly rules?: (folder: string | undefined) => PermissionRules;
  /** Your connectors with how Claude Code reaches each. Undefined: Claude Code couldn't say, or has servers Beluga doesn't know of. */
  readonly connectors?: () => Promise<ReadonlyArray<{ readonly name: string; readonly config?: Readonly<Record<string, unknown>> }> | undefined>;
}

/** The run that asks: who it's for, and its project's folder. */
export interface CatalogRun extends RunFor {
  readonly folder?: string;
  /** The folder it works in: a worktree of `folder`, or the same. */
  readonly cwd?: string;
  /** The agent that runs: a server set up in two agents goes by the name this one knows. */
  readonly runtime?: string;
  /** You watch its chat: its tools' apps are drawn (src/mcp-apps). */
  readonly appsShown?: boolean;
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
    const [servers, skills, connectors, skillsLeftOut] = await Promise.all([this.sources.servers(run.folder), this.sources.skills(run.folder, run.cwd), this.sources.connectors?.(), this.sources.skillsLeftOut?.(run.folder, run.cwd)]);
    const merged = mergeServers(servers, this.sources.accounts);
    await this.warm(merged.filter((s) => !s.server.off));
    return new RunCatalog(merged, mergeSkills(skills), suites, this.connections, { setUp: skills, ...(skillsLeftOut ? { skillsLeftOut } : {}), ...(connectors ? { connectors } : {}), rules: () => this.sources.rules?.(run.folder) ?? NO_RULES, names: this.sources.names?.(run.folder) ?? [], ...(run.runtime ? { runtime: run.runtime } : {}), ...(run.appsShown ? { appsShown: true } : {}) });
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

/** What a run's tools are found and called under. */
export interface RunTerms {
  /** Read when asked: a rule the owner adds counts at once, also in a run that goes on. */
  readonly rules: () => PermissionRules;
  /** Names of servers the owner has elsewhere: what a rule says of one is about that server. */
  readonly names?: readonly string[];
  readonly runtime?: string;
  readonly appsShown?: boolean;
  /** Every skill its agents have, also those never offered here. */
  readonly setUp?: readonly SkillSetup[];
  readonly skillsLeftOut?: readonly string[];
  readonly connectors?: ReadonlyArray<{ readonly name: string; readonly config?: Readonly<Record<string, unknown>> }>;
}

/** An entry an agent may call, under its one name. */
export interface Callable {
  readonly name: string;
  readonly entry: CatalogEntry;
}

/** One run's catalog. Its tools are read when asked, so a change a server makes shows. */
export class RunCatalog {
  private readonly own: readonly CatalogEntry[];
  /** The servers that are on. */
  private readonly list: readonly CatalogServer[];
  /** Each server's part of its tools' names, by the server's id. */
  private readonly prefixes: ReadonlyMap<string, string>;
  /** Which tool has each full name. It keeps it for the run, so a tool that comes later never takes the name of one found before. */
  private readonly named = new Map<string, string>();

  constructor(
    /** The ones that are off too: they keep their names, and a rule with one is about them. */
    private readonly all: readonly CatalogServer[],
    skills: readonly SkillSetup[],
    suites: Readonly<Record<string, ToolSuite>>,
    private readonly connections: ServerConnections,
    private readonly terms: RunTerms = { rules: () => NO_RULES },
  ) {
    this.list = all.filter((s) => !s.server.off);
    this.prefixes = prefixesOf(all, terms.runtime, terms.names);
    this.own = [...skills.map(skillEntry), ...Object.entries(suites).flatMap(([server, suite]) => suite.tools.map((t) => belugaEntry(server, t)))];
  }

  /** Folders of skills this catalog doesn't have, and why, in words. */
  get skillsLeftOut(): readonly string[] {
    return this.terms.skillsLeftOut ?? [];
  }

  entries(): CatalogEntry[] {
    return [...this.tools().map((t) => t.entry), ...this.own];
  }

  entry(id: string): CatalogEntry | undefined {
    return this.entries().find((e) => e.id === id);
  }

  /** The name an agent calls this entry by: the one its own program would show (`mcp__linear__create_issue`), or the account's own when a server has several. A skill goes by its own name. */
  nameOf(entry: CatalogEntry): string {
    if (entry.kind === 'skill') return entry.name;
    if (entry.kind === 'beluga') return toolName(entry.server!, entry.name);
    return this.tools().find((t) => t.entry.id === entry.id)?.full ?? entry.name;
  }

  /** The tool with this name, which may also be another agent's name for it. `many`: it stands for more than one, as a server with several accounts does. */
  callable(name: string): Callable | 'many' | undefined {
    const own = this.own.find((e) => e.kind === 'beluga' && this.nameOf(e) === name);
    if (own) return { name, entry: own };
    const tools = this.tools();
    const exact = tools.find((t) => t.full === name);
    if (exact) return { name, entry: exact.entry };
    const also = tools.filter((t) => t.from.sources.some((s) => fullName(s.name, t.entry.name) === name));
    return also.length > 1 ? 'many' : also[0] && { name: also[0].full, entry: also[0].entry };
  }

  skill(name: string): CatalogEntry | undefined {
    const bare = fold(name.trim().replace(/^\/+/, ''));
    const named = (of: (e: CatalogEntry) => string | undefined): CatalogEntry | undefined => this.own.find((e) => e.kind === 'skill' && fold(of(e) ?? '') === bare);
    return bare ? (named((e) => e.name) ?? named((e) => e.also)) : undefined;
  }

  /** The owner's permission rules as they are now. */
  rules(): PermissionRules {
    return this.terms.rules();
  }

  /** What the owner's settings say of a tool or a skill: the strictest of Claude Code's rules and Codex's. `rules`: read once for many entries. */
  ruleOn(entry: CatalogEntry, rules = this.rules()): Rule | undefined {
    const { runtime } = this.terms;
    if (entry.kind === 'skill') return ruleOnSkill(rules, entry.name, entry.also);
    if (entry.kind === 'beluga') {
      const rule = ruleOnTool(rules, entry.server!, entry.name);
      // What Beluga's own tools ask is never settled by a yes in another program's settings.
      return rule === 'allow' ? undefined : rule;
    }
    const from = this.tools().find((t) => t.entry.id === entry.id)?.from;
    if (!from) return undefined;
    const claude = this.namesOf(from).map((server) => ruleOnTool(rules, server, entry.name));
    const codex = from.sources.filter((s) => s.runtime === 'codex' && !s.off).map((s) => codexAsks(s.approvals, entry.name, entry.annotations));
    if (claude.includes('deny')) return 'deny';
    if (claude.includes('ask') || codex.includes('ask')) return 'ask';
    return this.allowed(from, entry, runtime === 'codex' ? 'codex' : 'claude', rules) ? 'allow' : undefined;
  }

  /** Whether a sub-agent's own lists leave this out. Claude Code reads an entry there as it does a rule: a tool, a whole server, or a pattern. */
  keptFrom(entry: CatalogEntry, { tools, never }: AgentLimits): boolean {
    const says = (list: readonly string[]): boolean => {
      const rules = { ...NO_RULES, deny: list };
      if (entry.kind === 'skill') return ruleOnSkill(rules, entry.name, entry.also) !== undefined;
      const from = entry.kind === 'beluga' ? undefined : this.tools().find((t) => t.entry.id === entry.id)?.from;
      return (from ? this.namesOf(from) : [entry.server!]).some((server) => ruleOnTool(rules, server, entry.name) !== undefined);
    };
    return says(never) || (tools !== undefined && !tools.includes('*') && !says(tools));
  }

  /** Every name a rule may have for a server: its agents', its own here and the one in the list. */
  private namesOf(from: CatalogServer): string[] {
    return [...from.sources.map((s) => s.name), this.prefixes.get(from.id)!, baseOf(from)];
  }

  /**
   * A yes counts only for what it was given to: this agent's own entry, and no other server or account
   * of the same name. Which account an agent signed in to itself is not known here, so a server with
   * Beluga's own sign-in needs a rule that names the account, as this run does.
   */
  private allowed(from: CatalogServer, entry: CatalogEntry, runtime: ServerSource['runtime'], rules: PermissionRules): boolean {
    const { account } = from.server;
    const own = from.sources.filter((s) => s.runtime === runtime && !s.off);
    if (!own.length) return false;
    if (runtime === 'codex') return own.some((s) => codexAsks(account ? undefined : s.approvals, entry.name, entry.annotations) === 'allow');
    const named = (s: CatalogServer, off = false): string[] => s.sources.flatMap((x) => (x.runtime === runtime && (off || !x.off) ? [normalizeServer(x.name)] : []));
    const prefix = this.prefixes.get(from.id)!;
    const others = this.all.filter((s) => s.id !== from.id).flatMap((s) => named(s, true));
    const names = account ? (named(from).includes(prefix) ? [] : [prefix]) : named(from).filter((n) => !others.includes(n));
    return names.some((name) => ruleOnTool(rules, name, entry.name) === 'allow');
  }

  /** The servers whose tools' apps can be drawn, as Claude Code names them, with each tool's `_meta` (src/mcp-apps). */
  apps(): Array<{ readonly name: string; readonly tools: readonly ServerTool[] }> {
    return this.list.flatMap((s) => s.sources.filter((from) => from.runtime === 'claude').map((from) => ({ name: from.name, tools: this.connections.state(s.server).tools ?? [] })));
  }

  /**
   * What a run needs no copy of, as its tools are all here now. A server Beluga isn't signed in to,
   * or can't connect to, isn't part of it, nor a skill only its own agent can run.
   */
  stands(): StandsIn {
    const { setUp = [], connectors } = this.terms;
    const served = this.list.filter((s) => {
      const { status, tools } = this.connections.state(s.server);
      // A tool without a schema is one the agent could only guess at.
      return tools !== undefined && status !== 'needs-auth' && status !== 'failed' && (s.server.reach.kind !== 'connector' || tools.every((t) => t.inputSchema));
    });
    const named = (runtime: string): string[] => served.flatMap((s) => s.sources.filter((from) => from.runtime === runtime).map((from) => from.name));
    const skills = (runtime: string, here: boolean): string[] => [...new Set(setUp.filter((s) => s.runtime === runtime && !s.off && Boolean(this.skill(s.name)) === here).map((s) => s.name))];
    return {
      servers: { claude: named('claude'), codex: named('codex') },
      ...(connectors ? { connectors: connectors.filter((c) => !named('claude').includes(c.name)) } : {}),
      skills: { claude: skills('claude', true), codex: skills('codex', true) },
      keptSkills: { claude: skills('claude', false), codex: skills('codex', false) },
      same: (to) => served.some(({ server: { reach } }) => sameReach(reach, to)),
    };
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
    return this.connections.call(found.server, found.entry.name, args, signal, { apps: this.terms.appsShown === true });
  }

  /** The name of this tool alone: two that would be written the same (`a.b` and `a_b`) get a number. */
  private fullName(from: CatalogServer, tool: string): string {
    const key = JSON.stringify([from.id, tool]);
    const base = fullName(this.prefixes.get(from.id)!, tool);
    let name = base;
    for (let n = 2; (this.named.get(name) ?? key) !== key; n++) name = `${base}_${n}`;
    this.named.set(name, key);
    return name;
  }

  private tools(): Array<{ readonly entry: CatalogEntry; readonly server: McpServer; readonly from: CatalogServer; /** What an agent calls it by. */ readonly full: string }> {
    const ids = new Set<string>();
    return this.list.flatMap((from) => {
      const { name, server } = from;
      // A tool only its app may call is never the agent's.
      return (this.connections.state(server).tools ?? []).filter((t) => toolVisibility(t._meta).includes('model')).map((t) => {
        const base = `mcp:${fold(name)}/${fold(t.name)}`;
        let id = base;
        for (let n = 2; ids.has(id); n++) id = `${base}~${n}`;
        ids.add(id);
        return { server, from, full: this.fullName(from, t.name), entry: { id, kind: 'mcp' as const, name: t.name, description: t.description ?? t.title ?? '', server: name, ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}), ...(t.annotations ? { annotations: t.annotations } : {}) } };
      });
    });
  }
}

/**
 * Each server's part of a tool's name. The agent's own name for it, so what asks you, what is shown
 * and your rules read as before. Two servers never share one: those that would, such as two accounts,
 * go by their name in the list. `list` has the servers that are off too, so a name stays when one goes
 * on or off. `elsewhere`: names no server gets this way, as a rule of yours may mean another by it.
 */
function prefixesOf(list: readonly CatalogServer[], runtime: string | undefined, elsewhere: readonly string[] = []): ReadonlyMap<string, string> {
  const mine = (s: CatalogServer): ServerSource | undefined => s.sources.find((from) => from.runtime === (runtime === 'codex' ? 'codex' : 'claude'));
  const wanted = list.map((s) => ({ s, name: normalizeServer((mine(s) ?? s.sources[0]!).name), own: mine(s) !== undefined }));
  const out = new Map<string, string>();
  const taken = new Set<string>();
  const rest: CatalogServer[] = [];
  for (const { s, name, own } of wanted) {
    const same = wanted.filter((w) => w.name === name);
    if (same.length === 1 || (own && same.filter((w) => w.own).length === 1)) {
      out.set(s.id, name);
      taken.add(name);
    } else rest.push(s);
  }
  for (const name of elsewhere) taken.add(normalizeServer(name));
  for (const s of rest) {
    const base = baseOf(s);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
    out.set(s.id, name);
    taken.add(name);
  }
  return out;
}

/** A server's name in the list, as a part of a tool's name. */
const baseOf = (s: CatalogServer): string => fold(s.name).replace(/^_+|_+$/g, '');

/** The same program or address, with the same variables or headers. Where it runs isn't said there. */
function sameReach(reach: McpServer['reach'], to: OtherCopy): boolean {
  const key = (r: McpServer['reach']): string => sameServer({ name: '', reach: r });
  if ('url' in to) return (reach.kind === 'http' || reach.kind === 'sse') && key(reach) === key({ ...reach, url: to.url, headers: to.headers ?? {} });
  const [command = '', ...args] = to.command;
  return reach.kind === 'stdio' && key(reach) === key({ ...reach, command, args, env: to.env ?? {} });
}

const fullName = (server: string, tool: string): string => toolName(normalizeServer(server), normalizeServer(tool));

const skillEntry = (s: SkillSetup): CatalogEntry => ({ id: `skill:${fold(s.name)}`, kind: 'skill', name: s.name, ...(s.also ? { also: s.also } : {}), description: s.description ?? '', ...(s.file ? { file: s.file } : {}), ...(s.source ? { source: s.source } : {}) });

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
