import { isBelugaServer } from '../../shared/beluga-servers.js';
import { fold } from './capability.js';
import type { ToolApprovals } from './owner-rules.js';
import { hasOwnKey, type McpServer, sameProgram, sameServer } from './server.js';
import type { SkillSetup } from './setup.js';

/** One list from what each agent has: a server or a skill set up twice is one entry. Pure. */

/** Where an entry comes from: one agent's configuration. */
export interface ServerSource {
  readonly runtime: McpServer['runtime'];
  readonly name: string;
  readonly from: McpServer['from'];
  readonly where?: string;
  /** Turned off there. */
  readonly off?: true;
  /** Codex's: when it asks before a tool. */
  readonly approvals?: ToolApprovals;
}

export interface CatalogServer {
  /** The same for the same server and account, whatever its name. */
  readonly id: string;
  /** Its name in the list: no other server there has it. */
  readonly name: string;
  readonly sources: readonly ServerSource[];
  /** What to connect to, with every agent's exclusions on it. */
  readonly server: McpServer;
}

export interface KnownAccount {
  readonly id: string;
  readonly name: string;
}

/** A server Beluga must never connect to by itself: its own, or your Chrome (Claude Code drives that). */
const notOurs = (name: string): boolean => isBelugaServer(name) || /^claude[-_]in[-_]chrome$/i.test(name);

/** Each server once, with one entry for each of Beluga's sign-ins to it. */
export function mergeServers(servers: readonly McpServer[], accountsAt: (url: string) => readonly KnownAccount[]): CatalogServer[] {
  const groups = new Map<string, McpServer[]>();
  const limits = limitsOn(servers);
  for (const server of servers) {
    if (notOurs(server.name)) continue;
    const key = sameServer(server);
    groups.set(key, [...(groups.get(key) ?? []), server]);
  }
  const merged = [...groups.values()].flatMap((copies) => {
    const server = limits(together(copies));
    const { reach } = server;
    const sources = copies.map(sourceOf);
    const accounts = (reach.kind === 'http' || reach.kind === 'sse') && !hasOwnKey(reach) ? accountsAt(reach.url) : [];
    const entries = accounts.length ? accounts.map(({ id, name }) => ({ ...server, account: { id, name } })) : [server];
    return entries.map((s) => ({ id: sameServer(s), sources, server: s }));
  });
  return named(merged).sort((a, b) => a.name.localeCompare(b.name));
}

/** Skills as an agent may be offered them: each once, without the ones turned off or only yours to start. The project's come first, then yours. */
export function mergeSkills(skills: readonly SkillSetup[]): SkillSetup[] {
  const rank = { project: 0, user: 1, plugin: 2, admin: 3, system: 4 } as const;
  const same = (a: SkillSetup) => (b: SkillSetup): boolean => (a.file !== undefined && a.file === b.file) || namesOf(a).some((n) => namesOf(b).includes(n));
  // Codex doesn't say that a skill is only yours to start: Claude's copy of it does.
  const manual = skills.filter((s) => s.manual);
  const offered = skills.filter((s) => !s.off && !manual.some(same(s))).sort((a, b) => rank[a.from] - rank[b.from]);
  const out: SkillSetup[] = [];
  for (const skill of offered) if (!out.some(same(skill))) out.push(skill);
  return out;
}

/** A skill's name, and the other one its agent takes for it. */
const namesOf = (s: Pick<SkillSetup, 'name' | 'also'>): string[] => [s.name, ...(s.also ? [s.also] : [])].map(fold);

/**
 * A no in one agent's settings holds for every copy of the server, also where that copy is turned off
 * or signed in as someone else: a rule that refuses it, a tool left out, a list of the only ones to use.
 */
function limitsOn(servers: readonly McpServer[]): (server: McpServer) => McpServer {
  const copies = new Map<string, McpServer[]>();
  for (const s of servers) copies.set(sameProgram(s), [...(copies.get(sameProgram(s)) ?? []), s]);
  return (server) => {
    const all = copies.get(sameProgram(server)) ?? [];
    const lists = all.flatMap((c) => (c.only ? [c.only] : []));
    const only = lists.length ? lists.reduce((a, b) => a.filter((t) => b.includes(t))) : undefined;
    return { ...server, ...(all.some((c) => c.denied) ? { off: true as const, denied: true as const } : {}), ...(only ? { only } : {}), except: [...new Set(all.flatMap((c) => c.except))] };
  };
}

/** The copies of one server as one: on when any is. Turned off in one agent only, it's still the other's. */
function together(copies: readonly McpServer[]): McpServer {
  const on = copies.filter((c) => !c.off);
  const used = on.length ? on : copies;
  // The project's own copy says the folder it runs in.
  const first = used.find((c) => c.from === 'project') ?? used[0]!;
  const oauth = used.map((c) => (c.reach.kind === 'http' || c.reach.kind === 'sse' ? c.reach.oauth : undefined)).find((o) => o?.clientId);
  const reach = oauth && (first.reach.kind === 'http' || first.reach.kind === 'sse') ? { ...first.reach, oauth } : first.reach;
  // The same whichever copies are on, so the names of the others don't change with it.
  const { label } = copies.find((c) => c.from === 'project') ?? copies[0]!;
  const { off: _off, ...rest } = first;
  return { ...rest, label, reach, ...(on.length ? {} : { off: true as const }) };
}

type Unnamed = Omit<CatalogServer, 'name'>;

/** Names that tell the entries apart: with the account, else where each is from, else a number. */
function named(entries: readonly Unnamed[]): CatalogServer[] {
  const count = new Map<string, number>();
  for (const e of entries) count.set(fold(e.server.label), (count.get(fold(e.server.label)) ?? 0) + 1);
  const taken = new Set<string>();
  return entries.map((e) => {
    const { label, account } = e.server;
    const tell = account?.name ?? e.sources.map((s) => s.where ?? (s.runtime === 'codex' ? 'Codex' : 'Claude'))[0]!;
    const base = count.get(fold(label))! > 1 ? `${label} (${tell})` : label;
    let name = base;
    for (let n = 2; taken.has(fold(name)); n++) name = `${base} ${n}`;
    taken.add(fold(name));
    return { ...e, name };
  });
}

const sourceOf = (s: McpServer): ServerSource => ({ runtime: s.runtime, name: s.name, from: s.from, ...(s.where ? { where: s.where } : {}), ...(s.off ? { off: true as const } : {}), ...(s.approvals ? { approvals: s.approvals } : {}) });
