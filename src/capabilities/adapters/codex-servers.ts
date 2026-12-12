import os from 'node:os';
import path from 'node:path';
import type { ApprovalMode, ToolApprovals } from '../domain/owner-rules.js';
import type { McpServer, Reach } from '../domain/server.js';

/** Your Codex's MCP servers, from the entries its `config/read` gives (codex/mcp.ts), as Beluga connects to them. Pure. */

/** One `mcp_servers.<name>` table, whole. */
export interface CodexServerEntry {
  readonly name: string;
  readonly config: Readonly<Record<string, unknown>>;
  /**
   * The folder of the project whose `.codex/config.toml` sets it, or a part of it; unset: all yours.
   * Others may write there, so Beluga never connects to it: only Codex does, as you trusted it to.
   */
  readonly project?: string;
}

type Json = { readonly [key: string]: unknown };
type Vars = Readonly<Record<string, string | undefined>>;
const record = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const strings = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(record(v)).filter((e): e is [string, string] => typeof e[1] === 'string'));
const ms = (seconds: unknown): number | undefined => (typeof seconds === 'number' && seconds > 0 ? seconds * 1_000 : undefined);

export function codexServers(entries: readonly CodexServerEntry[], vars: Vars, home = os.homedir()): McpServer[] {
  return entries.map(({ name, config, project }) => {
    const startMs = ms(config.startup_timeout_sec) ?? (typeof config.startup_timeout_ms === 'number' ? config.startup_timeout_ms : undefined);
    const callMs = ms(config.tool_timeout_sec);
    const approvals = approvalsOf(config);
    return {
      runtime: 'codex',
      name,
      label: name,
      from: project ? 'project' : 'user',
      ...(project ? { where: path.basename(project), project } : {}),
      reach: project ? { kind: 'unsupported', why: THEIRS } : reachOf(config, vars, home),
      ...(config.enabled === false ? { off: true as const } : {}),
      ...(Array.isArray(config.enabled_tools) ? { only: texts(config.enabled_tools) } : {}),
      except: texts(config.disabled_tools),
      ...(approvals ? { approvals } : {}),
      ...(startMs ? { startMs } : {}),
      ...(callMs ? { callMs } : {}),
    };
  });
}

const MODES: readonly string[] = ['auto', 'prompt', 'writes', 'approve'] satisfies ApprovalMode[];
/** A mode this Beluga doesn't know asks: never less than the owner wanted. */
const modeOf = (v: unknown): ApprovalMode | undefined => (v === undefined || v === null ? undefined : MODES.includes(v as string) ? (v as ApprovalMode) : 'prompt');

function approvalsOf(config: Json): ToolApprovals | undefined {
  const all = modeOf(config.default_tools_approval_mode);
  const tools = Object.fromEntries(Object.entries(record(config.tools)).flatMap(([name, t]) => (modeOf(record(t).approval_mode) ? [[name, modeOf(record(t).approval_mode)!]] : [])));
  return all || Object.keys(tools).length ? { ...(all ? { all } : {}), tools } : undefined;
}

const THEIRS = 'This project’s own .codex/config.toml sets it up, and others may change that file. It stays with Codex: Beluga doesn’t start it.';

function reachOf(config: Json, vars: Vars, home: string): Reach {
  // Codex can run a server on another machine (environment_id): Beluga can't follow it there.
  if (text(config.environment_id) && config.environment_id !== 'local') return { kind: 'unsupported', why: 'Codex runs it on another computer.' };
  const command = text(config.command);
  if (command) {
    const named = (Array.isArray(config.env_vars) ? config.env_vars : []).flatMap((v) => (typeof v === 'string' ? [v] : text(record(v).name) && (record(v).source ?? 'local') === 'local' ? [text(record(v).name)!] : []));
    const given = Object.fromEntries(named.flatMap((n) => (vars[n] !== undefined ? [[n, vars[n]!]] : [])));
    const cwd = text(config.cwd) ? path.resolve(home, text(config.cwd)!) : undefined;
    return { kind: 'stdio', command, args: texts(config.args), env: { ...given, ...strings(config.env) }, inherits: 'few', ...(cwd ? { cwd } : {}) };
  }
  const url = text(config.url);
  if (!url) return { kind: 'unsupported', why: 'Its settings have no command and no address.' };
  const bearer = text(config.bearer_token_env_var);
  if (bearer && !vars[bearer]) return { kind: 'unsupported', why: `The variable ${bearer} isn’t set. Set it in Settings › Environment.` };
  const fromVars = Object.entries(strings(config.env_http_headers)).flatMap(([header, name]) => (vars[name] !== undefined ? [[header, vars[name]!] as const] : []));
  const oauth = {
    ...(text(record(config.oauth).client_id) ? { clientId: text(record(config.oauth).client_id)! } : {}),
    ...(Array.isArray(config.scopes) ? { scopes: texts(config.scopes) } : {}),
    ...(text(config.oauth_resource) ? { resource: text(config.oauth_resource)! } : {}),
  };
  return { kind: 'http', url, headers: { ...strings(config.http_headers), ...Object.fromEntries(fromVars), ...(bearer ? { Authorization: `Bearer ${vars[bearer]}` } : {}) }, ...(Object.keys(oauth).length ? { oauth } : {}) };
}
