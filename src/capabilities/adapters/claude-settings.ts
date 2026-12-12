import { readdirSync, readFileSync } from 'node:fs';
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
  return [...ownClaudeSettings(places), ...adminClaudeSettings(places.managed)];
}

export function ownClaudeSettings(places: ClaudePlaces): Json[] {
  return read(path.join(places.vars.CLAUDE_CONFIG_DIR || path.join(places.home ?? os.homedir(), '.claude'), 'settings.json'));
}

/** Your administrator's: their file, then each one in managed-settings.d, in order. */
export function adminClaudeSettings(managed = managedSettings()): Json[] {
  const folder = path.join(path.dirname(managed), 'managed-settings.d');
  let more: string[] = [];
  try {
    more = readdirSync(folder).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort();
  } catch {
    // Most have none.
  }
  return [managed, ...more.map((f) => path.join(folder, f))].flatMap(read);
}

function read(file: string): Json[] {
  try {
    return [record(JSON.parse(readFileSync(file, 'utf8')))];
  } catch {
    return [];
  }
}

function managedSettings(): string {
  if (process.platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  return process.platform === 'win32' ? 'C:\\Program Files\\ClaudeCode\\managed-settings.json' : '/etc/claude-code/managed-settings.json';
}
