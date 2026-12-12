import { normalizeServer, splitMcpToolName } from '../../mcp-apps/domain/tool-name.js';
import type { CapabilityReport, CapabilityRow, CapabilitySuggestion, ReportDays } from '../../shared/capabilities.js';
import type { LoadedServer, LoadedSkill } from '../ports/load-log.js';
import { fold, isToolUse, serverKey } from './capability.js';
import { type ServerSetup, type SkillSetup, type ToolLoading, type ToolSetup, serverContext, tokensOf, toolChars } from './setup.js';
import { type Judged, type JudgedServer, type JudgedSkill, suggest } from './suggestions.js';
import type { CapabilityUse } from './use.js';

/** What one agent has: the servers and skills it lists now, and what its conversations were given. */
export interface AgentSetup {
  readonly runtime: string;
  readonly loading: ToolLoading;
  /** Since when the record has all it used. */
  readonly from: number;
  /** Undefined: it couldn't be asked (or not yet). */
  readonly servers?: readonly ServerSetup[];
  readonly skills: readonly SkillSetup[];
  readonly loadedServers: ReadonlyMap<string, LoadedServer>;
  readonly loadedSkills: ReadonlyMap<string, LoadedSkill>;
}

export interface ReportInput {
  readonly days: ReportDays;
  readonly now: number;
  readonly uses: readonly CapabilityUse[];
  readonly agents: readonly AgentSetup[];
  readonly importing: boolean;
  readonly checking: boolean;
}

const DAY = 86_400_000;

/** A model of your own runs in Claude Code, with Claude's servers and skills. */
const agentOf = (runtime: string): string => (runtime === 'local' ? 'claude' : runtime);

/** Uses of one thing: in the period, and ever. */
interface Tally {
  readonly name: string;
  readonly server?: string;
  readonly kind: CapabilityUse['kind'];
  calls: number;
  errors: number;
  first: number;
  last: number;
}

const NONE = { calls: 0, errors: 0 } as const;
const counted = (t: Tally | undefined): Pick<CapabilityRow, 'calls' | 'errors' | 'lastUsed'> => (t ? { calls: t.calls, errors: t.errors, lastUsed: t.last } : NONE);
const belugas = (server: string): boolean => fold(server) === 'beluga' || fold(server).startsWith('beluga_');

/** The report (shared/capabilities.ts) from what was used and what's set up. Pure. */
export function buildReport(input: ReportInput): CapabilityReport {
  const { days, now, agents } = input;
  const uses = input.uses.map((u) => ({ ...u, runtime: agentOf(u.runtime) }));
  const start = now - days * DAY;
  const runtimes = [...new Set([...agents.map((a) => a.runtime), ...uses.map((u) => u.runtime)])];
  const rows: CapabilityRow[] = [];
  const judged: Judged[] = [];
  for (const runtime of runtimes) {
    const agent = agents.find((a) => a.runtime === runtime) ?? { runtime, loading: 'names' as const, from: start, skills: [], loadedServers: new Map(), loadedSkills: new Map() };
    const used = uses.filter((u) => u.runtime === runtime);
    const s = serverRows(agent, used, start);
    const k = skillRows(agent, used, start);
    rows.push(...s.rows, ...k.rows);
    if (agent.from <= start) judged.push(...s.judged, ...k.judged);
  }
  // Calls not read yet would make a used server look unused.
  const { suggestions, tooNew } = input.importing ? { suggestions: [] as CapabilitySuggestion[], tooNew: 0 } : suggest(judged, start);
  return {
    days,
    counted: input.importing ? [] : agents.filter((a) => rows.some((r) => r.runtime === a.runtime)).map((a) => ({ runtime: a.runtime, from: a.from, short: a.from > start })),
    importing: input.importing,
    checking: input.checking,
    unasked: input.checking ? [] : agents.filter((a) => !a.servers && uses.some((u) => u.runtime === a.runtime)).map((a) => a.runtime),
    rows,
    suggestions,
    tooNew,
  };
}

function tally<U extends CapabilityUse>(uses: readonly U[], start: number, key: (u: U) => string): Map<string, Tally> {
  const out = new Map<string, Tally>();
  for (const u of uses) {
    const k = key(u);
    const t = out.get(k) ?? { name: u.name, ...(u.server ? { server: u.server } : {}), kind: u.kind, calls: 0, errors: 0, first: u.at, last: u.at };
    out.set(k, t);
    t.first = Math.min(t.first, u.at);
    t.last = Math.max(t.last, u.at);
    if (u.at < start) continue;
    t.calls++;
    if (u.error) t.errors++;
  }
  return out;
}

/** An agent's servers, each by a key of its own: `my-db` and `my_db` are two. */
function keyed(servers: readonly ServerSetup[]): Map<string, ServerSetup> {
  const out = new Map<string, ServerSetup>();
  for (const s of servers) {
    const key = serverKey(s.row.name);
    out.set(out.has(key) ? `${key}:${normalizeServer(s.row.name)}` : key, s);
  }
  return out;
}

/** Which of the servers a use is of, and of which tool: one whose name has `__` in it may have been split at the wrong place. */
function placer(listed: ReadonlyMap<string, ServerSetup>): (u: CapabilityUse) => { readonly key: string; readonly name: string } {
  const names = [...listed.values()].map((s) => s.row.name);
  const keys = new Map([...listed].map(([key, s]) => [s.row.name, key]));
  const known = new Map<string, { readonly key: string; readonly name: string }>();
  return ({ server = '', name }) => {
    const whole = `mcp__${normalizeServer(server)}__${name}`;
    const had = known.get(whole);
    if (had) return had;
    const split = splitMcpToolName(whole, names);
    const at = split ? { key: keys.get(split.server)!, name: split.tool } : { key: serverKey(server), name };
    known.set(whole, at);
    return at;
  };
}

function serverRows(agent: AgentSetup, used: readonly CapabilityUse[], start: number): { rows: CapabilityRow[]; judged: JudgedServer[] } {
  const { runtime, loading, loadedServers } = agent;
  const listed = keyed(agent.servers ?? []);
  const placeOf = placer(listed);
  const calls = used.filter((u) => u.server !== undefined).map((u) => ({ ...u, ...placeOf(u) }));
  const byServer = tally(calls, start, (u) => u.key);
  const byTool = tally(calls.filter((u) => isToolUse(u.capability)), start, (u) => `${u.key}/${fold(u.name)}`);
  // Beluga's own servers aren't in any agent's list: what its conversations were given says them.
  const given = [...loadedServers].filter(([key, l]) => belugas(l.name) && !listed.has(key) && l.last >= start).map(([key]) => key);
  const rows: CapabilityRow[] = [];
  const judged: JudgedServer[] = [];
  for (const key of new Set([...listed.keys(), ...given, ...byServer.keys()])) {
    const setup = listed.get(key);
    const loaded = loadedServers.get(setup ? serverKey(setup.row.name) : key);
    const t = byServer.get(key);
    const name = setup?.row.name ?? loaded?.name ?? t!.server!;
    const label = setup?.row.label ?? name;
    const kind = belugas(name) ? 'beluga' : 'mcp';
    const off = setup?.row.status === 'disabled';
    const setUp = Boolean(setup) || given.includes(key);
    // Not connected now, its tools are those its last conversations had.
    const tools: readonly ToolSetup[] = setup?.tools.length ? setup.tools : setUp && loading !== 'schemas' ? (loaded?.tools ?? []).map((n) => ({ name: n, chars: 0 })) : [];
    const mine = [...byTool].filter(([k]) => k.startsWith(`${key}/`)).map(([k, v]) => [k.slice(key.length + 1), v] as const);
    const usedTools = mine.filter(([, v]) => v.calls > 0).length;
    const context = setUp && !off ? serverContext(name, tools, setup?.instructions ?? loaded?.instructions ?? 0, loading) : undefined;
    rows.push({ id: `${runtime}:server:${key}`, level: 'server', kind, runtime, label, ...counted(t), ...(context ? { context } : {}), ...(tools.length ? { tools: tools.length } : {}), usedTools, ...(setUp || (agent.servers && kind === 'mcp') ? { setUp } : {}), ...(off ? { off: true as const } : {}) });
    const names = new Map([...tools.map((x) => [fold(x.name), x.name] as const), ...mine.map(([k, v]) => [k, v.name] as const)]);
    for (const [toolKey, tool] of names) {
      const has = tools.find((x) => fold(x.name) === toolKey);
      rows.push({
        id: `${runtime}:tool:${key}/${toolKey}`,
        level: 'tool',
        kind,
        runtime,
        label: has?.name ?? tool,
        server: label,
        ...counted(byTool.get(`${key}/${toolKey}`)),
        ...(has && !off ? { context: { tokens: tokensOf(toolChars(name, has, loading)), counts: loading } } : {}),
        ...(has ? { setUp: true } : {}),
        ...(off ? { off: true as const } : {}),
      });
    }
    if (setup && context && kind === 'mcp') {
      const idle = tools.filter((x) => !byTool.get(`${key}/${fold(x.name)}`)?.calls);
      judged.push({ type: 'server', runtime, setup, calls: t?.calls ?? 0, tools: tools.map((x) => fold(x.name)), usedTools, context, idle: { tokens: tokensOf(idle.reduce((n, x) => n + toolChars(name, x, loading), 0)), counts: loading }, first: earliest(loaded?.first, t?.first) });
    }
  }
  return { rows, judged };
}

function skillRows(agent: AgentSetup, used: readonly CapabilityUse[], start: number): { rows: CapabilityRow[]; judged: JudgedSkill[] } {
  const { runtime, loadedSkills } = agent;
  const files = new Map<string, SkillSetup>();
  for (const s of agent.skills) if (!files.has(fold(s.name))) files.set(fold(s.name), s);
  // A skill's own name counts for it, also where another skill's folder has that name: either may be the one used.
  const others = new Map([...files].flatMap(([key, s]) => (s.also && !files.has(fold(s.also)) ? [[fold(s.also), key] as const] : [])));
  const byName = tally(used.filter((u) => u.kind === 'skill'), start, (u) => others.get(fold(u.name)) ?? fold(u.name));
  const mayBe = (s: SkillSetup): number => (s.also && files.has(fold(s.also)) ? (byName.get(fold(s.also))?.calls ?? 0) : 0);
  // Skills that come with the agent have no file here: they're those its conversations list.
  const given = [...loadedSkills].filter(([key, l]) => l.last >= start && !others.has(key)).map(([key]) => key);
  const rows: CapabilityRow[] = [];
  const judged: JudgedSkill[] = [];
  for (const key of new Set([...files.keys(), ...given, ...byName.keys()])) {
    const setup = files.get(key);
    const loaded = loadedSkills.get(key);
    const t = byName.get(key);
    const setUp = Boolean(setup) || given.includes(key);
    const context = setUp && !setup?.off ? { tokens: tokensOf(loaded?.chars ?? setup!.chars), counts: 'description' as const } : undefined;
    rows.push({ id: `${runtime}:skill:${key}`, level: 'skill', kind: 'skill', runtime, label: setup?.name ?? loaded?.name ?? t!.name, ...counted(t), ...(context ? { context } : {}), ...(setUp || agent.servers ? { setUp } : {}), ...(setup ? { from: setup.from, ...(setup.where ? { where: setup.where } : {}) } : {}), ...(setup?.off ? { off: true as const } : {}) });
    if (setup && context) judged.push({ type: 'skill', runtime, setup, calls: (t?.calls ?? 0) + mayBe(setup), context, first: earliest(loaded?.first, t?.first, setup.added) });
  }
  return { rows, judged };
}

const earliest = (...times: ReadonlyArray<number | undefined>): number | undefined => {
  const known = times.filter((t): t is number => t !== undefined);
  return known.length ? Math.min(...known) : undefined;
};
