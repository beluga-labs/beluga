import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { McpServerConfig, McpServerStatus } from '@anthropic-ai/claude-agent-sdk';
import { encodeProjectDir, pathVariants } from './claude-sessions.js';

/**
 * Which turns connect to your web MCP servers before they start, with the tool list cache on (discovery-cache.ts).
 * A server gives its instructions (how to use it) only when Claude Code connects, never from the cache, and Claude
 * Code takes them back when the server goes away. It writes both in the chat's transcript, so that says what the
 * model has now: a chat that lacks a server's instructions connects.
 */

/** The servers whose instructions a chat has, and those it was ever told something of. */
export interface Told {
  readonly has: ReadonlySet<string>;
  readonly ever: ReadonlySet<string>;
}

type Servers = Readonly<Record<string, McpServerConfig>>;
type Seen = Pick<McpServerStatus, 'name' | 'status'>;

/** Tries in a row without an answer after which a server isn't waited for: Claude Code tries it on each turn by itself. */
const GIVE_UP = 2;

export class ServerInstructions {
  /** Connected, and gave none. */
  private readonly silent = new Set<string>();
  private readonly misses = new Map<string, number>();
  /** Connected when a chat's last turn started, and the model answered since: its transcript says by now if they gave some. */
  private readonly answered = new Map<string, readonly (readonly [name: string, key: string])[]>();

  /** `told`: what the transcript of the session `chat` says; undefined for a new chat, or when it can't be read. */
  mustConnect(chat: string | undefined, told: Told | undefined, servers: Servers): boolean {
    if (chat === undefined || !told) return true;
    for (const [name, key] of this.answered.get(chat) ?? []) if (!told.ever.has(name)) this.silent.add(key);
    this.answered.delete(chat);
    return webKeys(servers).some(([name, key]) => !told.has.has(name) && !this.silent.has(key) && (this.misses.get(key) ?? 0) < GIVE_UP);
  }

  /** How the servers are when a turn starts. `connects`: what mustConnect said for it. */
  started(servers: Servers, connects: boolean, seen: readonly Seen[]): void {
    for (const [name, key] of webKeys(servers)) {
      const status = seen.find((s) => s.name === name)?.status;
      if (status === 'connected') this.misses.delete(key);
      // A cached one says 'pending' too, but not on a turn that connects.
      else if (status === 'pending') this.misses.set(key, (this.misses.get(key) ?? 0) + (connects ? 1 : 0));
      else if (status !== undefined) this.misses.set(key, GIVE_UP);
    }
  }

  /** The model answered in a turn that started with these. */
  modelAnswered(chat: string, servers: Servers, seen: readonly Seen[]): void {
    const connected = webKeys(servers).filter(([name]) => seen.some((s) => s.name === name && s.status === 'connected'));
    if (connected.length) this.answered.set(chat, connected);
  }
}

/** What the model was told in a session of `cwd`, after its last compaction. Undefined: no transcript to read. */
export async function toldIn(configDir: string, cwd: string, session: string): Promise<Told | undefined> {
  for (const dir of new Set(pathVariants(cwd).map(encodeProjectDir))) {
    const told = await readTold(path.join(configDir, 'projects', dir, `${session}.jsonl`)).catch(() => undefined);
    if (told) return told;
  }
  return undefined;
}

async function readTold(file: string): Promise<Told> {
  const has = new Set<string>();
  const ever = new Set<string>();
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!line.includes('mcp_instructions_delta') && !line.includes('compact_boundary')) continue;
    const entry = parse(line);
    if (!entry || entry.isSidechain) continue;
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') has.clear();
    if (entry.type !== 'attachment' || entry.attachment?.type !== 'mcp_instructions_delta') continue;
    for (const name of entry.attachment.addedNames ?? []) has.add(name), ever.add(name);
    for (const name of entry.attachment.removedNames ?? []) has.delete(name);
  }
  return { has, ever };
}

interface Entry {
  readonly type?: string;
  readonly subtype?: string;
  readonly isSidechain?: boolean;
  readonly attachment?: { readonly type?: string; readonly addedNames?: readonly string[]; readonly removedNames?: readonly string[] };
}

function parse(line: string): Entry | undefined {
  try {
    return JSON.parse(line) as Entry;
  } catch {
    return undefined; // The line it was stopped in.
  }
}

/** Each web server by its name and settings: another address under the same name is another server. */
function webKeys(servers: Servers): Array<readonly [name: string, key: string]> {
  return Object.entries(servers).flatMap(([name, config]) => ('url' in config ? [[name, createHash('sha256').update(JSON.stringify([name, config])).digest('hex')] as const] : []));
}
