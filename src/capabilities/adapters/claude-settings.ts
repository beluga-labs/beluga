import { readFileSync } from 'node:fs';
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
