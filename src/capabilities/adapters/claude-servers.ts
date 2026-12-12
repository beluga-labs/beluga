import os from 'node:os';
import path from 'node:path';
import { everyServerName, expand, ownerMcpEntries, turnedOffServers } from '../../agent/runtime/claude/owner-mcp.js';
import { adminClaudeSettings, type ClaudePlaces, claudeSettings, ownClaudeSettings } from './claude-settings.js';
import type { PermissionRules } from '../domain/owner-rules.js';
import { type ClaudeRules, type McpServer, type Reach, type ServerRule, underClaudeRules } from '../domain/server.js';

/** Your Claude Code's MCP servers for one folder, whole, with its rules on them. Reads its files, changes none. */

/** `folder`: a project's, or a worktree of it. Unset: only what is yours everywhere. */
export function claudeServers(folder: string | undefined, places: ClaudePlaces): McpServer[] {
  const home = places.home ?? os.homedir();
  const rules = claudeRules(places);
  return ownerMcpEntries([folder ?? home], places.vars, home, { withOff: true }).map((e) => {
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
      ...(e.off ? { off: true as const } : {}),
      reach: reachOf(config, project),
      except: policies.filter((p) => p.permission_policy === 'always_deny').map((p) => text(p.name)).filter((n): n is string => Boolean(n)),
      ...(typeof config.timeout === 'number' && config.timeout >= 1_000 ? { callMs: config.timeout } : {}),
    };
    return underClaudeRules(server, rules);
  });
}

/** The names that a rule of yours may mean a server of yours by, in any project. */
export const claudeServerNames = (places: ClaudePlaces): string[] => everyServerName(places.vars, places.home ?? os.homedir());

/** Claude's rules on what another agent has: Beluga offers its servers to Claude too, so what they refuse isn't used at all. */
export function underYourClaudeRules(servers: readonly McpServer[], places: ClaudePlaces): McpServer[] {
  const rules = claudeRules(places);
  return servers.map((s) => underClaudeRules(s, rules));
}

/** Your claude.ai connectors by the names Claude Code gives them, with its rules on them. */
export function claudeConnectors(names: readonly string[], folder: string | undefined, places: ClaudePlaces): McpServer[] {
  const home = places.home ?? os.homedir();
  const rules = claudeRules(places);
  const off = new Set(turnedOffServers(folder ?? home, places.vars, home));
  return names.map((name) => underClaudeRules({ runtime: 'claude', name, label: name.replace(/^claude\.ai /, ''), from: 'claude.ai', reach: { kind: 'connector' }, except: [], ...(off.has(name) ? { off: true as const } : {}) }, rules));
}

/** Your Claude Code's permission rules, with your administrator's. */
export function claudePermissions(places: ClaudePlaces): PermissionRules {
  const all = claudeSettings(places).map((s) => record(s.permissions));
  return { deny: all.flatMap((p) => texts(p.deny)), ask: all.flatMap((p) => texts(p.ask)), allow: all.flatMap((p) => texts(p.allow)) };
}

/** Whether you let Claude Code use your claude.ai connectors at all. */
export function connectorsOn(places: ClaudePlaces): boolean {
  return !/^(0|false|no|off)$/i.test(places.vars.ENABLE_CLAUDEAI_MCP_SERVERS ?? '') && !claudeSettings(places).some((s) => s.disableClaudeAiConnectors === true);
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

/** As https://code.claude.com/docs/en/managed-mcp says: lists add up, and an administrator can have only theirs allow. */
function claudeRules(places: ClaudePlaces): ClaudeRules {
  const [yours, theirs] = [ownClaudeSettings(places), adminClaudeSettings(places.managed)];
  const envOf = (all: readonly Json[]): Vars => Object.assign({}, ...all.map((s) => strings(s.env)));
  // Never the folder's own variables: a project would say what an entry means.
  const vars: Vars = { ...process.env, ...envOf(theirs) };
  const locked = theirs.some((s) => s.allowManagedMcpServersOnly === true);
  // A list of theirs that isn't one allows nothing.
  const lists = [...(locked ? [] : yours.filter((s) => Array.isArray(s.allowedMcpServers))), ...theirs.filter((s) => s.allowedMcpServers !== undefined)];
  return {
    deny: [...yours, ...theirs].flatMap((s) => texts(record(s.permissions).deny)),
    deniedServers: expand([...yours, ...theirs].flatMap((s) => entriesOf(s.deniedMcpServers)), { ...envOf(yours), ...vars }) as ServerRule[],
    ...(lists.length ? { allowedServers: lists.flatMap((s) => entriesOf(s.allowedMcpServers)).filter((r) => Object.keys(r).length === 1 && (r.serverName === undefined || ALLOWED_NAME.test(r.serverName))).map((r) => commandFilled(r, vars)) } : {}),
  };
}

/** A name with anything else is no entry of an allowlist: a claude.ai connector goes by its address there. */
const ALLOWED_NAME = /^[\w-]+$/;
type Vars = Readonly<Record<string, string | undefined>>;

function entriesOf(list: unknown): ServerRule[] {
  return (Array.isArray(list) ? list : []).map(record).map((r) => {
    const command = texts(r.serverCommand);
    return { ...(text(r.serverName) ? { serverName: text(r.serverName)! } : {}), ...(command.length ? { serverCommand: command } : {}), ...(text(r.serverUrl) ? { serverUrl: text(r.serverUrl)! } : {}) };
  });
}

/** Only a command's variables are filled in: an address to allow must say itself which host it is, so one with a variable allows nothing. */
const commandFilled = (rule: ServerRule, vars: Vars): ServerRule => (rule.serverCommand ? { serverCommand: expand(rule.serverCommand, vars) as string[] } : rule);
