import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { managedSettings } from '../../../capabilities/adapters/claude-settings.js';
import { frontmatter, plugins } from '../../../core/claude-code/skills.js';
import { isSearchTool } from '../../../shared/capability-calls.js';
import type { AgentLimits } from '../../types.js';

/**
 * The tools a sub-agent's own file gives it (`tools`, `disallowedTools`). Claude Code applies them to
 * its own names, and a call through Beluga's search has another one: Beluga applies them there.
 */

/** Those that come with Claude Code: what they leave out are tools of its own. */
const BUILT_IN: ReadonlySet<string> = new Set(['claude', 'claude-code-guide', 'Explore', 'fork', 'general-purpose', 'Plan', 'statusline-setup', 'web-fetch', 'workflow-subagent']);
const DEEP = 5;

export interface AgentPlaces {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Your own flags: `--agents` brings some too. */
  readonly flags?: readonly string[];
  /** Your administrator's folder (tests: somewhere else). */
  readonly managed?: string;
}

/**
 * What the agent that makes this call may use. Undefined: no limits of its own. `refused`: Beluga can't
 * tell, so the search's tools are not for it. A project's own agents count as that: these runs never load them.
 */
export async function limitsOfAgent(tool: string, agent: unknown, places: AgentPlaces): Promise<AgentLimits | { readonly refused: string } | undefined> {
  if (!isSearchTool(tool) || typeof agent !== 'string' || !agent) return undefined;
  const found = [...inFlags(agent, places.flags ?? []), ...(await inFiles(agent, places))];
  if (!found.length) return BUILT_IN.has(agent) ? undefined : { refused: `Beluga can’t read which tools the agent “${agent}” may use, so it can’t use Beluga’s search. Say so in your answer: the agent that started it can do this part itself.` };
  // More than one file with this name: what any of them leaves out stays out.
  const lists = found.flatMap((f) => (f.tools ? [f.tools] : []));
  const tools = lists.find((l) => !l.includes('*'));
  return { ...(tools ? { tools } : {}), never: found.flatMap((f) => f.never) };
}

async function inFiles(agent: string, { env, managed = path.dirname(managedSettings()) }: AgentPlaces): Promise<AgentLimits[]> {
  const home = env.CLAUDE_CONFIG_DIR || path.join(env.HOME || env.USERPROFILE || os.homedir(), '.claude');
  const places = [
    { dir: path.join(home, 'agents'), prefix: '' },
    { dir: path.join(managed, '.claude', 'agents'), prefix: '' },
    ...(await plugins(home)).map((p) => ({ dir: path.join(p.dir, 'agents'), prefix: `${p.name}:` })),
  ].filter((p) => agent.startsWith(p.prefix));
  const read = await Promise.all(places.map(async ({ dir, prefix }) => (await Promise.all((await filesIn(dir)).map((file) => readFile(file, 'utf8').catch(() => '')))).flatMap((text) => (agent === `${prefix}${frontmatter(text).fields.name ?? ''}` ? [limitsIn(text)] : []))));
  return read.flat();
}

async function filesIn(dir: string, deep = DEEP): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(entries.map(async (e) => (e.name.endsWith('.md') ? [path.join(dir, e.name)] : deep > 0 && !e.isFile() ? filesIn(path.join(dir, e.name), deep - 1) : [])));
  return found.flat();
}

/** The two lists of an agent file, however its YAML writes them: on one line, in brackets, or a line each. */
function limitsIn(text: string): AgentLimits {
  const lines = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]?.split(/\r?\n/) ?? [];
  const list = (key: string): string[] | undefined => {
    const at = lines.findIndex((l) => l.startsWith(`${key}:`));
    if (at < 0) return undefined;
    const end = lines.slice(at + 1).findIndex((l) => l.trim() && !/^[\s-]/.test(l));
    const words = [lines[at]!.slice(key.length + 1), ...lines.slice(at + 1, end < 0 ? undefined : at + 1 + end)].map((l) => l.replace(/(^|\s)#.*$/, '').replace(/^\s*-\s+/, ''));
    return words.join(',').match(/[^\s,[\]'"(]+(?:\([^)]*\))?/g) ?? [];
  };
  const tools = list('tools');
  return { ...(tools?.length ? { tools } : {}), never: list('disallowedTools') ?? [] };
}

function inFlags(agent: string, flags: readonly string[]): AgentLimits[] {
  return flags.flatMap((flag, i) => {
    const value = flag === '--agents' ? flags[i + 1] : flag.startsWith('--agents=') ? flag.slice('--agents='.length) : undefined;
    if (value === undefined) return [];
    try {
      const own = (JSON.parse(value) as Record<string, { tools?: unknown; disallowedTools?: unknown } | undefined>)[agent];
      const list = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : typeof v === 'string' ? v.split(',').map((t) => t.trim()) : undefined);
      const tools = list(own?.tools);
      return own ? [{ ...(tools ? { tools } : {}), never: list(own.disallowedTools) ?? [] }] : [];
    } catch {
      return [];
    }
  });
}
