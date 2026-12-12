import type { CapabilityReport, CapabilityRow, CapabilitySuggestion, ContextCounts, ReportDays, SkillFrom } from '@beluga/shared/capabilities.js';
import { RUNTIME_NAMES } from '@beluga/shared/agent-label.js';
import { compact } from './usage-model.js';

/** The words of the report on MCP servers, tools and skills. Pure. */

export const agentOf = (runtime: string): string => RUNTIME_NAMES[runtime] ?? runtime;

/** Every context number is an estimate, and looks like one. */
export const tokens = (n: number): string => `≈ ${compact(n)}`;

/** What an estimate counts, for its tooltip. */
export const COUNTS: Record<ContextCounts, string> = {
  names: 'An estimate: its tools’ names and its instructions. Claude Code gets a tool’s schema only when it looks the tool up.',
  schemas: 'An estimate: each tool’s name, description and schema, which Codex gets in every conversation.',
  search: 'An estimate: its line in Codex’s tool search. Codex gets a tool only when it looks it up.',
  description: 'An estimate: its name and description. The skill itself comes only when it’s used.',
};

export function why(s: CapabilitySuggestion, days: ReportDays): string {
  if (s.kind === 'twice') return `Same as ${s.twin ?? ''}`;
  if (s.kind === 'few-tools') return `${s.usedTools ?? 0} of ${s.tools ?? 0} tools used`;
  return `No calls in ${days} days`;
}

/** How to turn it off where Beluga has no button for it. */
export function how(s: CapabilitySuggestion): string {
  const codex = s.runtime === 'codex';
  if (s.kind === 'few-tools') return codex ? `Keep only the tools you use: list them in enabled_tools for ${s.name} in ~/.codex/config.toml.` : 'Keep only the tools you use: add the others to permissions.deny in ~/.claude/settings.json.';
  if (s.from === 'plugin') return `It comes with the ${s.where ?? s.name} plugin: turn the plugin off in ${codex ? 'Codex' : 'Claude Code (/plugin)'}.`;
  if (s.kind === 'unused-skill') {
    if (!codex) return 'Add disable-model-invocation: true at the top of its SKILL.md: then only you can start it.';
    return s.file ? `Add [[skills.config]] with path = '${s.file}' and enabled = false to ~/.codex/config.toml.` : 'Turn it off in ~/.codex/config.toml: a [[skills.config]] with its path and enabled = false.';
  }
  if (s.from === 'claude.ai') return 'It’s a claude.ai connector: disconnect it on claude.ai.';
  if (codex) return `Set enabled = false for ${s.name} in Codex’s config.toml.`;
  return s.from === 'project' ? `Run claude mcp remove "${s.name}" in ${s.where ?? 'its project'}’s folder.` : `Run claude mcp remove "${s.name}" -s user in a terminal.`;
}

/** "Claude would save about 3.2k tokens in each conversation, Codex ≈ 90": a conversation is one agent's, so they never add up. */
export function savings(suggestions: readonly CapabilitySuggestion[]): string {
  const by = new Map<string, number>();
  for (const s of suggestions) by.set(s.runtime, (by.get(s.runtime) ?? 0) + s.saves.tokens);
  return [...by].map(([runtime, n], i) => (i ? `${agentOf(runtime)} ${tokens(n)}` : `${agentOf(runtime)} would save about ${compact(n)} tokens in each conversation`)).join(', ');
}

/** The line under the chapter's title. */
export function statusLine(report: CapabilityReport | undefined, failed: boolean): string {
  if (failed) return 'Couldn’t get the report from Beluga';
  if (!report) return 'Counting…';
  if (report.importing) return 'Reading your past conversations: the numbers are still growing.';
  if (report.checking) return 'Asking your agents what they have set up…';
  if (report.unasked.length) return `Couldn’t ask ${report.unasked.map(agentOf).join(' and ')} what it has set up: only what it used shows.`;
  return 'What your agents can use, how often they do, and what it takes of every conversation’s context.';
}

/** One line an agent: since when its calls are counted, and whether that's too short for the period. */
export function countedSince({ counted, days }: CapabilityReport, now: number): string[] {
  const year = new Date(now).getFullYear();
  const day = (at: number): string => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric', ...(new Date(at).getFullYear() === year ? {} : { year: 'numeric' }) });
  return counted.map((c) =>
    c.short ? `${agentOf(c.runtime)} is counted since ${day(c.from)}, less than ${days} days: no advice on what to turn off.` : `${agentOf(c.runtime)} is counted since ${day(c.from)}.`,
  );
}

/** Where a skill is from. */
const SOURCE: Record<SkillFrom, (r: CapabilityRow) => string> = {
  user: () => 'Yours',
  project: (r) => (r.where ? `From ${r.where}` : 'From a project'),
  plugin: (r) => (r.where ? `From the ${r.where} plugin` : 'From a plugin'),
  system: (r) => `Comes with ${agentOf(r.runtime)}`,
  admin: () => 'Set by your administrator',
};

/** A row's second line, in parts: what it is beyond its name. */
export function detail(r: CapabilityRow): string[] {
  const of = r.level === 'tool' ? (r.server ?? '') : r.level === 'server' && r.tools ? `${r.usedTools ?? 0} of ${r.tools} tools used` : '';
  const state = r.off ? 'Turned off' : r.setUp === false ? 'Not in its setup now' : '';
  return [r.level === 'skill' && r.from ? SOURCE[r.from](r) : '', r.kind === 'beluga' && r.level === 'server' ? 'Beluga’s own' : '', of, state].filter(Boolean);
}
