import { createHash } from 'node:crypto';
import { type FileHandle, open } from 'node:fs/promises';
import path from 'node:path';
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

/**
 * What the model was told in a session, from its transcript. One with pictures in it grows to hundreds of MB, and a
 * turn waits for this: only the lines with a mark are decoded, and the next read goes on where this one ended.
 */
export class Transcripts {
  private readonly read = new Map<string, Read>();

  constructor(private readonly blockBytes = 4 * 1024 * 1024) {}

  /** After the last compaction of a session of `cwd`. Undefined: no transcript to read, or it was cut meanwhile. */
  async toldIn(configDir: string, cwd: string, session: string): Promise<Told | undefined> {
    for (const dir of new Set(pathVariants(cwd).map(encodeProjectDir))) {
      const told = await this.told(path.join(configDir, 'projects', dir, `${session}.jsonl`)).catch(() => undefined);
      if (told) return told;
    }
    return undefined;
  }

  private async told(name: string): Promise<Told> {
    const file = await open(name, 'r');
    try {
      const { ino, size } = await file.stat();
      const before = this.read.get(name);
      const goesOn = before !== undefined && before.ino === ino && before.end <= size && (await bytesAt(file, before.end - before.tail.length, before.end)).equals(before.tail);
      const { lines, end } = await markedLines(file, goesOn ? before.end : 0, size, this.blockBytes);
      const told = goesOn ? copyOf(before.told) : { has: new Set<string>(), ever: new Set<string>() };
      for (const line of lines.filter((l) => l.to <= end)) hear(told, (await bytesAt(file, line.from, line.to)).toString('utf8'));
      this.read.set(name, { ino, end, tail: await bytesAt(file, Math.max(0, end - TAIL_BYTES), end), told: copyOf(told) });
      // A last line without its end yet counts now, and is read again next time.
      for (const line of lines.filter((l) => l.to > end)) hear(told, (await bytesAt(file, line.from, line.to)).toString('utf8'));
      return told;
    } finally {
      await file.close();
    }
  }
}

/** How far a transcript was read (the end of a line), the bytes just before that, and what it said until there. */
interface Read {
  readonly ino: number;
  readonly end: number;
  readonly tail: Buffer;
  readonly told: Told;
}

const TAIL_BYTES = 256;
const MARKS = ['mcp_instructions_delta', 'compact_boundary'].map((mark) => Buffer.from(mark));
/** Read again at the next block, so a mark that two blocks share is found. */
const OVERLAP = Math.max(...MARKS.map((mark) => mark.length)) - 1;
const NEWLINE = 10;

/** Where the lines with a mark are, in order, and where the last whole line ends. Gives way between blocks. */
async function markedLines(file: FileHandle, start: number, size: number, blockBytes: number): Promise<{ lines: Array<{ from: number; to: number }>; end: number }> {
  const block = Buffer.allocUnsafe(Math.max(blockBytes, OVERLAP + 1));
  const lines: Array<{ from: number; to: number }> = [];
  let end = start;
  /** A marked line whose end is in a later block. */
  let unended: { from: number; to: number } | undefined;
  for (let at = start; at < size; ) {
    const bytes = await filled(file, block.subarray(0, Math.min(block.length, size - at)), at);
    let from = 0;
    if (unended) {
      // From where it starts: the overlap can hold the end of the line before it.
      const newline = bytes.indexOf(NEWLINE, Math.max(0, unended.from - at));
      if (newline >= 0) {
        unended.to = at + newline + 1;
        unended = undefined;
      }
      from = newline < 0 ? bytes.length : newline + 1;
    }
    // Where each mark is next: kept, so many marked lines don't search the rest of the block again for the other one.
    const next = MARKS.map((mark) => bytes.indexOf(mark, from));
    while (from < bytes.length) {
      MARKS.forEach((mark, i) => {
        if (next[i]! >= 0 && next[i]! < from) next[i] = bytes.indexOf(mark, from);
      });
      const hits = next.filter((hit) => hit >= 0);
      if (!hits.length) break;
      const hit = Math.min(...hits);
      const before = bytes.lastIndexOf(NEWLINE, hit);
      const newline = bytes.indexOf(NEWLINE, hit);
      const line = { from: before < 0 ? end : at + before + 1, to: newline < 0 ? size : at + newline + 1 };
      if (line.from !== lines.at(-1)?.from) lines.push(line);
      if (newline < 0) {
        unended = lines.at(-1);
        break;
      }
      from = newline + 1;
    }
    const last = bytes.lastIndexOf(NEWLINE);
    if (last >= 0) end = Math.max(end, at + last + 1);
    at += at + bytes.length >= size ? bytes.length : bytes.length - OVERLAP;
  }
  return { lines, end };
}

const bytesAt = (file: FileHandle, from: number, to: number): Promise<Buffer> => filled(file, Buffer.alloc(to - from), from);

/** Fewer bytes than the file had: Claude Code cut it meanwhile, and what was read of it no longer holds. */
async function filled(file: FileHandle, bytes: Buffer, at: number): Promise<Buffer> {
  const { bytesRead } = await file.read(bytes, 0, bytes.length, at);
  if (bytesRead < bytes.length) throw new Error('The transcript was cut while it was read.');
  return bytes;
}

const copyOf = (told: Told): { has: Set<string>; ever: Set<string> } => ({ has: new Set(told.has), ever: new Set(told.ever) });

/** What one line of a transcript changes. */
function hear(told: { has: Set<string>; ever: Set<string> }, line: string): void {
  const entry = parse(line);
  if (!entry || entry.isSidechain) return;
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') told.has.clear();
  if (entry.type !== 'attachment' || entry.attachment?.type !== 'mcp_instructions_delta') return;
  for (const name of entry.attachment.addedNames ?? []) told.has.add(name), told.ever.add(name);
  for (const name of entry.attachment.removedNames ?? []) told.has.delete(name);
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

export const hasWebServer = (servers: Servers): boolean => webKeys(servers).length > 0;

/** Each web server by its name and settings: another address under the same name is another server. */
function webKeys(servers: Servers): Array<readonly [name: string, key: string]> {
  return Object.entries(servers).flatMap(([name, config]) => ('url' in config ? [[name, createHash('sha256').update(JSON.stringify([name, config])).digest('hex')] as const] : []));
}
