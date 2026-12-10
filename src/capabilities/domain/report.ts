import type { CapabilityReport, CapabilityRow, CapabilitySuggestion, ReportDays } from '../../shared/capabilities.js';
import type { LoadedServer, LoadedSkill } from '../ports/load-log.js';
import { fold } from './capability.js';
import { type ServerSetup, type SkillSetup, type ToolLoading, type ToolSetup, serverContext, tokensOf, toolChars } from './setup.js';
import { type Judged, type JudgedServer, type JudgedSkill, suggest } from './suggestions.js';
import type { CapabilityUse } from './use.js';

/** What one agent has: the servers and skills it lists now, and what its conversations were given. */
export interface AgentSetup {
  readonly runtime: string;
  readonly loading: ToolLoading;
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
  const { days, now, uses, agents } = input;
  const start = now - days * DAY;
  const runtimes = [...new Set([...agents.map((a) => a.runtime), ...uses.map((u) => u.runtime)])];
  const rows: CapabilityRow[] = [];
  const judged: Judged[] = [];
  for (const runtime of runtimes) {
    const agent = agents.find((a) => a.runtime === runtime) ?? { runtime, loading: 'names' as const, skills: [], loadedServers: new Map(), loadedSkills: new Map() };
    const used = uses.filter((u) => u.runtime === runtime);
    const s = serverRows(agent, used, start);
    const k = skillRows(agent, used, start);
    rows.push(...s.rows, ...k.rows);
    judged.push(...s.judged, ...k.judged);
  }
  // Calls not read yet would make a used server look unused.
  const { suggestions, tooNew } = input.importing ? { suggestions: [] as CapabilitySuggestion[], tooNew: 0 } : suggest(judged, start);
  const since = uses.reduce((n, u) => Math.min(n, u.at), Infinity);
  return {
    days,
    ...(Number.isFinite(since) ? { since } : {}),
    importing: input.importing,
    checking: input.checking,
    unasked: input.checking ? [] : agents.filter((a) => !a.servers && uses.some((u) => u.runtime === a.runtime)).map((a) => a.runtime),
    rows,
    suggestions,
    tooNew,
  };
}

function tally(uses: readonly CapabilityUse[], start: number, key: (u: CapabilityUse) => string): Map<string, Tally> {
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

function serverRows(agent: AgentSetup, used: readonly CapabilityUse[], start: number): { rows: CapabilityRow[]; judged: JudgedServer[] } {
  const { runtime, loading, loadedServers } = agent;
  const calls = used.filter((u) => u.server !== undefined);
  const byServer = tally(calls, start, (u) => fold(u.server!));
  const byTool = tally(calls, start, (u) => `${fold(u.server!)}/${fold(u.name)}`);
  const listed = new Map((agent.servers ?? []).map((s) => [fold(s.row.name), s]));
  // Beluga's own servers aren't in any agent's list: what its conversations were given says them.
  const given = [...loadedServers].filter(([key, l]) => belugas(l.name) && !listed.has(key) && l.last >= start).map(([key]) => key);
  const rows: CapabilityRow[] = [];
  const judged: JudgedServer[] = [];
  for (const key of new Set([...listed.keys(), ...given, ...byServer.keys()])) {
    const setup = listed.get(key);
    const loaded = loadedServers.get(key);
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
  const byName = tally(used.filter((u) => u.kind === 'skill'), start, (u) => fold(u.name));
  const files = new Map<string, SkillSetup>();
  for (const s of agent.skills) if (!files.has(fold(s.name))) files.set(fold(s.name), s);
  // Skills that come with the agent have no file here: they're those its conversations list.
  const given = [...loadedSkills].filter(([, l]) => l.last >= start).map(([key]) => key);
  const rows: CapabilityRow[] = [];
  const judged: JudgedSkill[] = [];
  for (const key of new Set([...files.keys(), ...given, ...byName.keys()])) {
    const setup = files.get(key);
    const loaded = loadedSkills.get(key);
    const t = byName.get(key);
    const setUp = Boolean(setup) || given.includes(key);
    const context = setUp && !setup?.off ? { tokens: tokensOf(loaded?.chars ?? setup!.chars), counts: 'description' as const } : undefined;
    rows.push({ id: `${runtime}:skill:${key}`, level: 'skill', kind: 'skill', runtime, label: setup?.name ?? loaded?.name ?? t!.name, ...counted(t), ...(context ? { context } : {}), ...(setUp || agent.servers ? { setUp } : {}), ...(setup ? { from: setup.from, ...(setup.where ? { where: setup.where } : {}) } : {}), ...(setup?.off ? { off: true as const } : {}) });
    if (setup && context) judged.push({ type: 'skill', runtime, setup, calls: t?.calls ?? 0, context, first: earliest(loaded?.first, t?.first, setup.added) });
  }
  return { rows, judged };
}

const earliest = (...times: ReadonlyArray<number | undefined>): number | undefined => {
  const known = times.filter((t): t is number => t !== undefined);
  return known.length ? Math.min(...known) : undefined;
};
