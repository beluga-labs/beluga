import { createHash } from 'node:crypto';
import { normalizeServer } from '../../mcp-apps/domain/tool-name.js';
import { addressMatches } from './address-pattern.js';
import type { ToolApprovals } from './owner-rules.js';
import { wildcard } from './words.js';

/**
 * One of your MCP servers as an agent's configuration has it, whole: what Beluga needs to connect to
 * it by itself. It never leaves the daemon, because it can hold keys. Pure.
 */

/** Your own sign-in settings for a server, from its configuration. */
export interface OAuthSetup {
  readonly clientId?: string;
  readonly callbackPort?: number;
  readonly scopes?: readonly string[];
  readonly resource?: string;
}

export type Reach =
  | {
      readonly kind: 'stdio';
      readonly command: string;
      readonly args: readonly string[];
      /** The variables its configuration sets, values filled in. */
      readonly env: Readonly<Record<string, string>>;
      /** What it gets besides: everything (Claude), or the few every program needs (Codex). */
      readonly inherits: 'all' | 'few';
      readonly cwd?: string;
    }
  | { readonly kind: 'http' | 'sse'; readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly oauth?: OAuthSetup }
  /** A claude.ai connector: only Claude Code reaches it. */
  | { readonly kind: 'connector' }
  | { readonly kind: 'unsupported'; readonly why: string };

export interface McpServer {
  readonly runtime: 'claude' | 'codex';
  /** Its name in that agent's configuration. */
  readonly name: string;
  /** The name to show: a plugin's server without its plugin. */
  readonly label: string;
  readonly from: 'user' | 'project' | 'plugin' | 'claude.ai';
  /** Its plugin's or its project's name. */
  readonly where?: string;
  /** from 'project': the folder it is set for. */
  readonly project?: string;
  readonly reach: Reach;
  /** Turned off in the agent's configuration, or by a rule there: never connected to. */
  readonly off?: true;
  /** Refused by a rule, not only turned off: no other agent's copy of it is used either. */
  readonly denied?: true;
  /** Only these tools, when its configuration names them. */
  readonly only?: readonly string[];
  /** Never these tools: names, or patterns with `*`. */
  readonly except: readonly string[];
  /** Codex's: when it asks before a tool. */
  readonly approvals?: ToolApprovals;
  readonly startMs?: number;
  readonly callMs?: number;
  /** Connect without telling it that its tools' apps are drawn: it may then say less to the agent (src/mcp-apps). */
  readonly noApps?: true;
  /** Beluga's own sign-in this entry uses (sign-ins.ts): the same server with another account is another entry. */
  readonly account?: { readonly id: string; readonly name: string };
}

/** Whether the owner lets this tool be used: a server that is off has none. */
export function allowsTool(server: Pick<McpServer, 'off' | 'only' | 'except'>, tool: string): boolean {
  if (server.off) return false;
  if (server.only && !server.only.includes(tool)) return false;
  // Claude Code's rules name a tool with its odd characters replaced.
  return !server.except.some((e) => wildcard(e).test(tool) || wildcard(e).test(normalizeServer(tool)));
}

/**
 * What tells two servers apart: the command or address, its arguments, the account (its variables or
 * headers) and the folder it runs in (a project's server works on that project). Hashed: it holds keys.
 */
export function sameServer({ reach, name, account }: Pick<McpServer, 'reach' | 'name' | 'account'>): string {
  return digest(
    reach.kind === 'stdio'
      ? ['stdio', reach.command, reach.args, sorted(reach.env), reach.cwd ?? '']
      : reach.kind === 'http' || reach.kind === 'sse'
        ? ['web', webAddress(reach.url), sorted(Object.fromEntries(Object.entries(reach.headers).map(([k, v]) => [k.toLowerCase(), v]))), account?.id ?? null]
        : [reach.kind, name],
  );
}

/** What one connection is for: the server, and whether it's told of MCP Apps. */
export const connectionKey = (server: Pick<McpServer, 'reach' | 'name' | 'account' | 'noApps'>): string => (server.noApps ? digest([sameServer(server), 'no apps']) : sameServer(server));

/** What a limit on a server is on: the program or the address, whoever is signed in and wherever it runs. */
export const sameProgram = ({ reach, name }: Pick<McpServer, 'reach' | 'name'>): string =>
  digest(reach.kind === 'stdio' ? ['stdio', reach.command, reach.args] : reach.kind === 'http' || reach.kind === 'sse' ? ['web', webAddress(reach.url)] : [reach.kind, name]);

/** Its settings bring a key of their own, so a sign-in would never be used. */
export const hasOwnKey = (reach: Reach): boolean => (reach.kind === 'http' || reach.kind === 'sse') && Object.keys(reach.headers).some((h) => h.toLowerCase() === 'authorization');

/** Why a web address may not get a sign-in; undefined: it's https, or on this computer. */
export function notSafe(url: string | URL): string | undefined {
  if (!URL.canParse(String(url))) return 'Its address isn’t a web address.';
  const { protocol, hostname } = new URL(url);
  if (protocol === 'https:' || (protocol === 'http:' && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname))) return undefined;
  return `${hostname} isn’t on https, so a sign-in there could be read by others.`;
}

/** An address as two configurations may both write it: no trailing slash, no fragment. */
export function webAddress(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    u.pathname = u.pathname.replace(/\/+$/, '');
    return u.href;
  } catch {
    return url;
  }
}

/** The values in a server's configuration that no one may read: a message never repeats them. */
export function secretsOf(reach: Reach): string[] {
  if (reach.kind === 'stdio') return [...Object.values(reach.env), ...argumentsOf(reach.command, reach.args)];
  if (reach.kind !== 'http' && reach.kind !== 'sse') return [];
  const query = URL.canParse(reach.url) ? [...new URL(reach.url).searchParams.values(), ...loginIn(reach.url)] : [];
  // "Bearer abc": the word before is no secret, the rest is.
  return [...Object.values(reach.headers).flatMap((h) => [h, h.replace(/^\w+\s+/, '')]), ...query];
}

/** Programs that run another one: their first argument says which, and is no secret. */
const RUNNERS = /^(npx|bunx|uvx|pipx|node|bun|deno|python[\d.]*|py)(\.(exe|cmd))?$/i;

/** Any argument can be a key (`--token x`, `postgres://me:key@host`): only flags and the program it runs are not. */
function argumentsOf(command: string, args: readonly string[]): string[] {
  const program = RUNNERS.test(command.split(/[\\/]/).at(-1) ?? '') ? args.findIndex((a) => !a.startsWith('-')) : -1;
  return args.flatMap((arg, i) => {
    if (i === program) return [];
    const [, value] = /^--?[\w-]+(?:=(.*))?$/s.exec(arg) ?? [undefined, arg];
    return value ? [value, ...loginIn(value)] : [];
  });
}

/** The password in an address, and the name with it. */
function loginIn(url: string): string[] {
  if (!URL.canParse(url)) return [];
  const { username, password } = new URL(url);
  return [username, password].filter(Boolean).flatMap((v) => [v, plain(v)]);
}

function plain(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

/** Claude Code's rules on MCP servers, from settings.json and your administrator's. */
export interface ClaudeRules {
  /** permissions.deny. */
  readonly deny: readonly string[];
  readonly deniedServers: readonly ServerRule[];
  /** Unset: every server is allowed. */
  readonly allowedServers?: readonly ServerRule[];
}
/** One entry of those lists: it has one of these. */
export interface ServerRule {
  readonly serverName?: string;
  readonly serverCommand?: readonly string[];
  readonly serverUrl?: string;
}

/** The server with Claude Code's rules on it: off, or without the tools a rule denies. */
export function underClaudeRules(server: McpServer, rules: ClaudeRules): McpServer {
  const prefix = `mcp__${normalizeServer(server.name)}`;
  // A rule on some uses of a tool (`mcp__x__y(...)`) can't be checked here: the tool stays out.
  const deny = rules.deny.map((r) => r.replace(/\(.*\)$/s, '').trim()).filter((r) => r.startsWith('mcp__'));
  const whole = deny.some((r) => wildcard(r).test(prefix) || r === `${prefix}__*`);
  const denied = rules.deniedServers.some((r) => r.serverName === server.name || matchesReach(server.reach, r, true));
  const refused = whole || denied || (rules.allowedServers !== undefined && !isAllowed(server, rules.allowedServers));
  return { ...server, ...(refused ? { off: true as const, denied: true as const } : {}), except: [...server.except, ...deny.flatMap((r) => toolPart(r, prefix))] };
}

/** The tool names a deny rule names on this server: `mcp__figma__get_*` → `get_*`. */
function toolPart(rule: string, prefix: string): string[] {
  const at = rule.indexOf('__', 'mcp__'.length);
  if (at < 0) return [];
  return wildcard(rule.slice(0, at)).test(prefix) ? [rule.slice(at + 2)] : rule.startsWith(`${prefix}__`) ? [rule.slice(prefix.length + 2)] : [];
}

/** A name is only what the owner calls a server: it counts where the list has no command (no address, for a web server) to go by. */
function isAllowed(server: McpServer, list: readonly ServerRule[]): boolean {
  const key = server.reach.kind === 'stdio' ? 'serverCommand' : 'serverUrl';
  return list.some((r) => matchesReach(server.reach, r)) || (!list.some((r) => r[key] !== undefined) && list.some((r) => r.serverName === server.name));
}

function matchesReach(reach: Reach, rule: ServerRule, deny = false): boolean {
  if (reach.kind === 'stdio') return rule.serverCommand !== undefined && JSON.stringify(rule.serverCommand) === JSON.stringify([reach.command, ...reach.args]);
  return (reach.kind === 'http' || reach.kind === 'sse') && rule.serverUrl !== undefined && addressMatches(rule.serverUrl, reach.url, deny);
}

const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const sorted = (record: Readonly<Record<string, string>>): Array<[string, string]> => Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
