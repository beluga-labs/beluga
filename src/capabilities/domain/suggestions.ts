import type { CapabilitySuggestion, ContextEstimate } from '../../shared/capabilities.js';
import { fold, serverKey } from './capability.js';
import type { ServerSetup, SkillSetup } from './setup.js';

/** What to turn off, and why. Pure. */

export interface JudgedServer {
  readonly type: 'server';
  readonly runtime: string;
  readonly setup: ServerSetup;
  /** In the period. */
  readonly calls: number;
  /** Its tools' folded names. */
  readonly tools: readonly string[];
  readonly usedTools: number;
  readonly context: ContextEstimate;
  /** What the tools without a call take. */
  readonly idle: ContextEstimate;
  /** The earliest sign of it here; undefined: none yet. */
  readonly first?: number | undefined;
}

export interface JudgedSkill {
  readonly type: 'skill';
  readonly runtime: string;
  readonly setup: SkillSetup;
  readonly calls: number;
  readonly context: ContextEstimate;
  readonly first?: number | undefined;
}

export type Judged = JudgedServer | JudgedSkill;

/** "Few of many": at least this many tools, and at most one in this many used. */
const MANY_TOOLS = 10;
const FEW_SHARE = 5;
/** Two servers with the same tools are one only from this many on (two with a `search` each aren't). */
const SAME_TOOLS = 3;

/** The suggestions, most context first, and how many unused ones are too new for one (first seen after `start`). */
export function suggest(judged: readonly Judged[], start: number): { readonly suggestions: CapabilitySuggestion[]; readonly tooNew: number } {
  const suggestions: CapabilitySuggestion[] = [];
  let tooNew = 0;
  const servers = judged.filter((j): j is JudgedServer => j.type === 'server');
  const spare = twins(servers);
  for (const j of judged) {
    const s = j.type === 'server' ? ofServer(j, spare.get(j)) : ofSkill(j);
    if (!s) continue;
    if (j.first === undefined || j.first > start) tooNew++;
    else suggestions.push(s);
  }
  return { suggestions: suggestions.sort((a, b) => b.saves.tokens - a.saves.tokens || a.label.localeCompare(b.label)), tooNew };
}

function ofServer(j: JudgedServer, twin: JudgedServer | undefined): CapabilitySuggestion | undefined {
  // Not connected, it gives its agent nothing: turning it off saves nothing.
  if (!j.context.tokens) return undefined;
  const { row } = j.setup;
  const base = {
    runtime: j.runtime,
    name: row.name,
    label: row.label,
    ...(j.tools.length ? { tools: j.tools.length, usedTools: j.usedTools } : {}),
    from: row.from,
    ...(row.where ? { where: row.where } : {}),
    ...(row.canTurnOff ? { canTurnOff: true as const } : {}),
  };
  const id = (kind: string): string => `${kind}:${j.runtime}:${serverKey(row.name)}`;
  // One you use is never advised away, also where another does the same.
  if (j.calls && !j.usedTools) return undefined;
  if (twin && !j.calls) return { id: id('twice'), kind: 'twice', ...base, saves: j.context, twin: twin.setup.row.label === row.label ? twin.setup.row.name : twin.setup.row.label };
  if (!j.calls) return { id: id('unused-server'), kind: 'unused-server', ...base, saves: j.context };
  if (j.tools.length < MANY_TOOLS || j.usedTools * FEW_SHARE > j.tools.length || !j.idle.tokens) return undefined;
  // Turning it off would lose the few you use: the advice is to leave out the others.
  const { canTurnOff: _whole, ...rest } = base;
  return { id: id('few-tools'), kind: 'few-tools', ...rest, saves: j.idle };
}

function ofSkill(j: JudgedSkill): CapabilitySuggestion | undefined {
  // A skill only you can start tells the agent nothing: it takes no context.
  if (j.calls || !j.context.tokens) return undefined;
  return { id: `unused-skill:${j.runtime}:${fold(j.setup.name)}`, kind: 'unused-skill', runtime: j.runtime, name: j.setup.name, label: j.setup.name, saves: j.context, from: j.setup.from, ...(j.setup.where ? { where: j.setup.where } : {}), ...(j.setup.file ? { file: j.setup.file } : {}) };
}

/** Each server that another one of the same agent doubles, with that one: the one with more calls stays. */
function twins(servers: readonly JudgedServer[]): Map<JudgedServer, JudgedServer> {
  const out = new Map<JudgedServer, JudgedServer>();
  const ranked = [...servers].sort((a, b) => b.calls - a.calls || (a.first ?? Infinity) - (b.first ?? Infinity));
  ranked.forEach((j, i) => {
    const keeps = ranked.slice(0, i).find((k) => k.runtime === j.runtime && !out.has(k) && isSame(j, k));
    if (keeps) out.set(j, keeps);
  });
  return out;
}

function isSame(a: JudgedServer, b: JudgedServer): boolean {
  // Each in a project of its own: no conversation has both.
  if (a.setup.project !== undefined && b.setup.project !== undefined && a.setup.project !== b.setup.project) return false;
  // Both addresses known: one service for two databases has the same tools and is two servers.
  if (a.setup.same !== undefined && b.setup.same !== undefined) return a.setup.same === b.setup.same;
  return a.tools.length >= SAME_TOOLS && a.tools.length === b.tools.length && a.tools.every((t) => b.tools.includes(t));
}
