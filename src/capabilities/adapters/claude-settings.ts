import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Claude Code's settings that count for your own runs. Read only. */

export interface ClaudePlaces {
  /** The variables `${NAME}` in a server's settings stands for, in this folder. */
  readonly vars: NodeJS.ProcessEnv;
  readonly home?: string;
  /** Your administrator's settings (tests: somewhere else). */
  readonly managed?: string;
}

type Json = { readonly [key: string]: unknown };
const record = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

/** Your own settings and your administrator's: what your own runs load (never a project's, see owner-mcp.ts). */
export function claudeSettings(places: ClaudePlaces): Json[] {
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

/** Your administrator gives Claude Code servers of its own (managed-mcp.json, or in the managed settings). Beluga doesn't list those. */
export function hasMoreServers(managed = managedSettings()): boolean {
  if (existsSync(path.join(path.dirname(managed), 'managed-mcp.json'))) return true;
  try {
    return Object.keys(record(record(JSON.parse(readFileSync(managed, 'utf8'))).managedMcpServers)).length > 0;
  } catch {
    return false;
  }
}

/** The matchers of your Claude Code hooks that name MCP tools: they don't see a tool called through Beluga's search. */
export function mcpHooks(places: ClaudePlaces): string[] {
  const matchers = claudeSettings(places).flatMap((s) => Object.values(record(s.hooks)).flatMap((entries) => (Array.isArray(entries) ? entries : []).map((e) => record(e).matcher)));
  return [...new Set(matchers.filter((m): m is string => typeof m === 'string' && m.includes('mcp__')))];
}
