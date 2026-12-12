import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { McpServerConfig, Options } from '@anthropic-ai/claude-agent-sdk';
import { belugaHome } from '../../../core/home.js';
import type { StandsIn } from '../../types.js';

/**
 * A Claude run whose servers and skills are behind Beluga's search (src/capabilities/desk.ts) loads no
 * copy of its own of what the search has. Claude Code's built-in tools, your hooks, your permission
 * rules and every typed /name stay. What the search doesn't have stays too.
 */

/** The text of the Workflow tool goes into every request when this skill isn't there: 18,000 characters. */
const WORKFLOW = 'workflow-authoring';
/** How Claude Code names a project's skill on a run of yours (skill-plugins.ts). */
const PROJECT = 'project:';

/**
 * The servers to start the run with, and whether Claude Code reads no others. `elsewhere`: it runs on
 * another subscription of yours, whose claude.ai connectors aren't the ones known here: it goes on reading its own.
 */
export function withHiddenServers(own: Readonly<Record<string, McpServerConfig>>, stands: StandsIn | undefined, elsewhere = false): { readonly servers: Record<string, McpServerConfig>; readonly strictMcpConfig?: true } {
  // Its other servers can't be named here, so it has to go on reading them all itself.
  if (!stands?.connectors) return { servers: { ...own } };
  const gone = new Set(stands.servers.claude);
  if (elsewhere) return { servers: Object.fromEntries(Object.entries(own).filter(([name]) => !gone.has(name))) };
  const connectors = stands.connectors.flatMap((c) => (c.config ? [[c.name, c.config as unknown as McpServerConfig] as const] : []));
  return { servers: { ...Object.fromEntries([...Object.entries(own).filter(([name]) => !gone.has(name)), ...connectors]) }, strictMcpConfig: true };
}

type SkillOptions = Pick<Options, 'plugins' | 'skills' | 'settings'>;

/** `known`: every skill this Claude Code said it has. Undefined: it couldn't say, so none is taken off its list by being left out. */
export function withHiddenSkills(options: Pick<Options, 'plugins' | 'skills'>, stands: StandsIn | undefined, known: readonly string[] | undefined): SkillOptions {
  if (!stands) return options;
  const gone = new Set(stands.skills.claude);
  const kept = stands.keptSkills.claude.flatMap((name) => [name, `${PROJECT}${name}`]);
  // The ones that come with Claude Code, or from your claude.ai account: it keeps their names, and reads the rest when it uses one.
  const its = (known ?? []).filter((name) => name !== WORKFLOW && !gone.has(name.startsWith(PROJECT) ? name.slice(PROJECT.length) : name) && !kept.includes(name));
  return {
    ...options,
    skills: known ? [...new Set([WORKFLOW, ...kept, ...its])] : 'all',
    // A sub-agent's list follows only these.
    settings: { skillOverrides: { ...Object.fromEntries(its.map((name) => [name, 'name-only' as const])), ...Object.fromEntries([...gone].map((name) => [name, 'user-invocable-only' as const])) } },
  };
}

/** `account`: another subscription's folder, as its claude.ai account brings skills of its own. */
const fileOf = (account: string | undefined): string => path.join(belugaHome(), `claude-skills${account ? `-${createHash('sha256').update(account).digest('hex').slice(0, 8)}` : ''}.json`);
const last = new Map<string, string>();

/** What a session said of its skills when it began (`system/init`): names only. Kept for the next run. */
export function rememberSkills(names: unknown, account?: string): void {
  if (!Array.isArray(names) || !names.length) return;
  const file = fileOf(account);
  const text = JSON.stringify(names.filter((n) => typeof n === 'string'));
  if (last.get(file) === text) return;
  last.set(file, text);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, { mode: 0o600 });
  } catch {
    // Known until Beluga ends.
  }
}

export function knownSkills(account?: string): readonly string[] | undefined {
  try {
    const file = fileOf(account);
    const names: unknown = JSON.parse(last.get(file) ?? readFileSync(file, 'utf8'));
    return Array.isArray(names) && names.length ? names.filter((n): n is string => typeof n === 'string') : undefined;
  } catch {
    return undefined;
  }
}
