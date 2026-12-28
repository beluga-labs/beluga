import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AgentRunInput } from '../types.js';
import type { AcpHttpMcpServer, AcpMcpServer, InitializeResponse } from './opencode/acp.js';
import type { ResolvedConfig } from './opencode/config.js';

/**
 * A run's tools on a factory (AgentRunInput.toolsHere) for the agents spoken to over ACP: OpenCode,
 * Copilot and the rest take them as the session starts. And what of the factory's own servers stays out
 * of a member's turn, where the agent has a way to say so (docs/factory.md, Tools there).
 */

type Here = AgentRunInput['toolsHere'];
type AcpInit = InitializeResponse & { readonly agentCapabilities?: { readonly mcpCapabilities?: { readonly http?: boolean } } };

/** What an agent takes from a client: web servers, programs, or both. */
export interface Takes {
  readonly web: boolean;
  readonly programs: boolean;
}

/** Programs are ACP's baseline; web servers only when the agent says so. */
export const takesOf = (init: InitializeResponse): Takes => ({ web: Boolean((init as AcpInit).agentCapabilities?.mcpCapabilities?.http), programs: true });

/** The run's tools as ACP servers, and the names of those this agent can't take. A lean run gets none, as with every agent. */
export function hereServers(input: Pick<AgentRunInput, 'toolsHere' | 'lean'>, takes: Takes): { readonly servers: ReadonlyArray<AcpHttpMcpServer | AcpMcpServer>; readonly without: readonly string[] } {
  const all = Object.entries(input.lean ? {} : (input.toolsHere?.servers ?? {}));
  const fits = all.filter(([, s]) => (s.type === 'http' ? takes.web : takes.programs));
  return {
    servers: fits.map(([name, s]) => (s.type === 'http' ? { type: 'http' as const, name, url: s.url, headers: [] } : { name, command: s.command, args: s.args, env: Object.entries(s.env).map(([k, value]) => ({ name: k, value })) })),
    without: all.filter((x) => !fits.includes(x)).map(([name]) => name),
  };
}

export const withoutWords = (agent: string, names: readonly string[]): string => `${agent} can’t use ${names.join(', ')} here: it doesn’t take that kind of tool from Beluga`;

/**
 * A call's name for Beluga's gate: a tool of one of these servers (`slack_post`, `slack-post`,
 * `mcp_slack_post`…, as the agent says it) as `mcp__slack__post`. A call already known as something
 * else (a command, an edit) stays that, whatever a server is called.
 */
export function hereToolName(said: string, known: string, here: Here): string {
  if (!known.startsWith('mcp__')) return known;
  for (const s of Object.keys(here?.servers ?? {}).sort((x, y) => y.length - x.length)) {
    const form = [`mcp__${s}__`, `mcp_${s}_`, `${s}__`, `${s}_`, `${s}-`, `${s}/`, `${s}.`].find((f) => said.startsWith(f) && said.length > f.length);
    if (form) return `mcp__${s}__${said.slice(form.length)}`;
  }
  return known;
}

const record = (v: unknown): Readonly<Record<string, unknown>> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * OpenCode's config that turns every server it was set up with off, for a member's turn: `enabled` in
 * OpenCode 1, `disabled` under `mcp.servers` in 2. Throws when its config couldn't be read: which
 * servers it has isn't known then, and they would come along.
 */
export function openCodeOff(resolved: ResolvedConfig | undefined, here: Here): Record<string, unknown> {
  if (!here?.member) return {};
  if (!resolved) throw new Error('Beluga couldn’t read how OpenCode is set up on this factory, so it can’t keep the factory’s own tools out of your run. Try again, or pick another agent.');
  const mcp = record(resolved.mcp);
  const second = typeof record(mcp.servers).type === 'string' ? {} : record(mcp.servers);
  const first = Object.entries(mcp).filter(([name, c]) => name !== 'servers' || typeof record(c).type === 'string');
  const off = {
    ...Object.fromEntries(first.filter(([, c]) => typeof record(c).type === 'string').map(([name, c]) => [name, { ...record(c), enabled: false }])),
    ...(Object.keys(second).length ? { servers: Object.fromEntries(Object.entries(second).map(([name, c]) => [name, { ...record(c), disabled: true }])) } : {}),
  };
  return Object.keys(off).length ? { mcp: off } : {};
}

/** Copilot's flags for the same: its built-in servers (its account's), and each in its own mcp-config.json. */
export function copilotOff(here: Here, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!here?.member) return [];
  const file = path.join(env.COPILOT_HOME || path.join(homedir(), '.copilot'), 'mcp-config.json');
  let names: string[] = [];
  try {
    names = Object.keys(record(record(JSON.parse(readFileSync(file, 'utf8'))).mcpServers));
  } catch (err) {
    // None set up. One that is there and doesn't read is no answer.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Beluga couldn’t read how Copilot is set up on this factory, so it can’t keep the factory’s own tools out of your run. Try again, or pick another agent.');
  }
  return ['--disable-builtin-mcps', ...names.flatMap((n) => ['--disable-mcp-server', n])];
}
