import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The names of the MCP servers set up here, from Claude Code's and Codex's own settings. Only the
 * names are read out (a server's settings can hold keys). Read again at most once a minute.
 */
const KEEP_MS = 60_000;

export interface KnownServersOptions {
  /** Claude Code's ~/.claude.json. */
  readonly claudeJson: string;
  /** Codex's folder (~/.codex). */
  readonly codexHome: string;
  readonly now?: () => number;
}

export function knownServers(opts: KnownServersOptions): () => readonly string[] {
  let names: readonly string[] = [];
  let at = -Infinity;
  return () => {
    const now = (opts.now ?? Date.now)();
    if (now - at >= KEEP_MS) {
      at = now;
      names = [...new Set([...claudeServers(opts.claudeJson), ...codexServers(path.join(opts.codexHome, 'config.toml'))])];
    }
    return names;
  };
}

type Json = { readonly [key: string]: unknown };
const record = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

function claudeServers(file: string): string[] {
  try {
    const all = record(JSON.parse(readFileSync(file, 'utf8')));
    return [all, ...Object.values(record(all.projects)).map(record)].flatMap((p) => Object.keys(record(p.mcpServers)));
  } catch {
    return [];
  }
}

/** The `[mcp_servers.<name>]` tables of a config.toml, and their sub-tables' (`.env`). */
function codexServers(file: string): string[] {
  try {
    return [...readFileSync(file, 'utf8').matchAll(/^\s*\[mcp_servers\.(?:"([^"\n]+)"|([\w-]+))/gm)].map((m) => (m[1] ?? m[2])!);
  } catch {
    return [];
  }
}
