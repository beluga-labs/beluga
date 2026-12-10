import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ownerMcpEntries, turnedOffServers } from '../../agent/runtime/claude/owner-mcp.js';
import { type ClaudeRules, type McpServer, type Reach, type ServerRule, underClaudeRules } from '../domain/server.js';

/** Your Claude Code's MCP servers for one folder, whole, with its rules on them. Reads its files, changes none. */

export interface ClaudePlaces {
  /** The variables `${NAME}` in a server's settings stands for, in this folder. */
  readonly vars: NodeJS.ProcessEnv;
  readonly home?: string;
  /** Your administrator's settings (tests: somewhere else). */
  readonly managed?: string;
}

/** `folder`: a project's, or a worktree of it. Unset: only what is yours everywhere. */
export function claudeServers(folder: string | undefined, places: ClaudePlaces): McpServer[] {
  const home = places.home ?? os.homedir();
  const rules = claudeRules(places);
  return ownerMcpEntries([folder ?? home], places.vars, home).map((e) => {
    const project = e.from === 'project' ? e.project : undefined;
    const config = e.config as unknown as Json;
    const policies = Array.isArray(config.tools) ? config.tools.map(record) : [];
    const server: McpServer = {
      runtime: 'claude',
      name: e.name,
      label: e.plugin ? e.name.split(':').slice(2).join(':') || e.name : e.name,
      from: e.from,
      ...(e.plugin ? { where: e.plugin } : project ? { where: path.basename(project) } : {}),
      ...(project ? { project } : {}),
      reach: reachOf(config, project),
      except: policies.filter((p) => p.permission_policy === 'always_deny').map((p) => text(p.name)).filter((n): n is string => Boolean(n)),
      ...(typeof config.timeout === 'number' && config.timeout >= 1_000 ? { callMs: config.timeout } : {}),
    };
    return underClaudeRules(server, rules);
  });
}

/** Your claude.ai connectors by the names Claude Code gives them, with its rules on them. */
export function claudeConnectors(names: readonly string[], folder: string | undefined, places: ClaudePlaces): McpServer[] {
  const home = places.home ?? os.homedir();
  const rules = claudeRules(places);
  const off = new Set(turnedOffServers(folder ?? home, places.vars, home));
  return names.map((name) => underClaudeRules({ runtime: 'claude', name, label: name.replace(/^claude\.ai /, ''), from: 'claude.ai', reach: { kind: 'connector' }, except: [], ...(off.has(name) ? { off: true as const } : {}) }, rules));
}

/** Whether you let Claude Code use your claude.ai connectors at all. */
export function connectorsOn(places: ClaudePlaces): boolean {
  return !/^(0|false|no|off)$/i.test(places.vars.ENABLE_CLAUDEAI_MCP_SERVERS ?? '') && !settings(places).some((s) => s.disableClaudeAiConnectors === true);
}

type Json = { readonly [key: string]: unknown };
const record = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const strings = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(record(v)).filter((e): e is [string, string] => typeof e[1] === 'string'));

function reachOf(config: Json, project: string | undefined): Reach {
  if (config.type === undefined || config.type === 'stdio') {
    const command = text(config.command);
    if (command) return { kind: 'stdio', command, args: texts(config.args), env: strings(config.env), inherits: 'all', ...(project ? { cwd: project } : {}) };
  }
  const url = text(config.url);
  if (!url || (config.type !== undefined && config.type !== 'http' && config.type !== 'sse' && config.type !== 'streamable-http')) return { kind: 'unsupported', why: `Beluga can’t connect to a server of the type ${String(config.type)}.` };
  if (config.headersHelper !== undefined) return { kind: 'unsupported', why: 'A program of yours gives its headers (headersHelper): only Claude Code runs that.' };
  const own = record(config.oauth);
  const oauth = {
    ...(text(own.clientId) ? { clientId: text(own.clientId)! } : {}),
    ...(typeof own.callbackPort === 'number' ? { callbackPort: own.callbackPort } : {}),
    ...(text(own.scopes) ? { scopes: text(own.scopes)!.split(/\s+/) } : Array.isArray(own.scopes) ? { scopes: texts(own.scopes) } : {}),
  };
  return { kind: config.type === 'sse' ? 'sse' : 'http', url, headers: strings(config.headers), ...(Object.keys(oauth).length ? { oauth } : {}) };
}

function claudeRules(places: ClaudePlaces): ClaudeRules {
  const all = settings(places);
  const rules = (key: string): ServerRule[] | undefined => {
    const lists = all.map((s) => s[key]).filter(Array.isArray);
    return lists.length ? (lists.flat().map(record) as ServerRule[]) : undefined;
  };
  const allowedServers = rules('allowedMcpServers');
  return { deny: all.flatMap((s) => texts(record(s.permissions).deny)), deniedServers: rules('deniedMcpServers') ?? [], ...(allowedServers ? { allowedServers } : {}) };
}

/** Your own settings and your administrator's: what your own runs load (never a project's, see owner-mcp.ts). */
function settings(places: ClaudePlaces): Json[] {
  const mine = places.vars.CLAUDE_CONFIG_DIR || path.join(places.home ?? os.homedir(), '.claude');
  return [path.join(mine, 'settings.json'), places.managed ?? managedSettings()].flatMap((file) => {
    try {
      return [record(JSON.parse(readFileSync(file, 'utf8')))];
    } catch {
      return [];
    }
  });
}

function managedSettings(): string {
  if (process.platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  return process.platform === 'win32' ? 'C:\\Program Files\\ClaudeCode\\managed-settings.json' : '/etc/claude-code/managed-settings.json';
}
