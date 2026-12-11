import { fileURLToPath } from 'node:url';
import { CLAUDE_BUILT_INS } from '../../shared/skills.js';
import { resultText } from '../../shared/steps.js';
import { askerOf, wordsOf } from './asker.js';
import { type Capability, capabilityOf, promptCapability, resourceCapability, skillCapability, toolCapability } from './capability.js';
import type { Loaded } from '../ports/load-log.js';
import { loadedOf } from './loads.js';
import { skillFilesRead } from './skill-reads.js';
import { type UseEnd, skillKey, timedKey } from './use.js';

/**
 * What one line of a past conversation says about used capabilities: Claude Code's transcripts
 * (~/.claude/projects) and Codex's rollouts (~/.codex/sessions). A line that can't be read, or
 * says nothing of the kind, gives nothing. Pure.
 */

/** What the lines before said, kept between two reads of one file. */
export interface TranscriptPlace {
  readonly cwd?: string;
  /** Codex: the turn the lines belong to. */
  readonly turn?: string;
  /** Codex: it writes each command it ran as an entry of its own, so the call that asked for it says nothing more. */
  readonly items?: boolean;
  /** The turn the lines belong to is someone else's, or may be. */
  readonly theirs?: boolean;
  /** A turn before was, so a sub-agent of this conversation may be theirs. */
  readonly mixed?: boolean;
  /** Claude: the prompts of those turns. A sub-agent's lines name the one that started it. */
  readonly theirPrompts?: readonly string[];
  /** Codex: Beluga runs it, so a message without its line starts no turn of yours. */
  readonly beluga?: boolean;
  /** Codex: the conversation whose sub-agent this is. */
  readonly parent?: string;
  /** Calls of a local model still going, by the id it gave each (it may give the same one again later), and the key each is kept by. */
  readonly open?: Readonly<Record<string, string>>;
}

export type TranscriptEvent =
  /** A capability was called; with `end`, the line also says how it ended. */
  | { readonly type: 'use'; readonly call: string; readonly capability: Capability; readonly at: number; readonly end?: UseEnd; /** On a model of your own, not Claude's: the id it gave the call. */ readonly local?: string }
  /** A call ended, known only by its id. */
  | { readonly type: 'end'; readonly call: string; readonly at: number; readonly size: number; readonly failed: boolean }
  /** Codex took in a skill in a turn: given with the message (`name`), or a SKILL.md it opened by itself. */
  | { readonly type: 'skill'; readonly turn: string; readonly at: number; readonly name?: string; readonly file?: string }
  /** The conversation was given these servers' tools, or these skills. */
  | { readonly type: 'loaded'; readonly loaded: Loaded };

export interface LineRead {
  readonly place: TranscriptPlace;
  readonly events: readonly TranscriptEvent[];
}

export interface ReadWith {
  /** The MCP servers known here, by name. */
  readonly servers: readonly string[];
  /** Your home folder: `~` in a command. */
  readonly home: string;
  /** Your names, as Beluga writes them before your messages. */
  readonly you: readonly string[];
}

export type LineReader = (line: string, place: TranscriptPlace, using: ReadWith) => LineRead;

type Json = { readonly [key: string]: unknown };
const record = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function parse(line: string): Json | undefined {
  try {
    return record(JSON.parse(line));
  } catch {
    return undefined;
  }
}

/** A skill typed as /name: Claude Code writes its message first (its own commands, like /clear, write their name first). */
const TYPED_SKILL = /^\s*<command-message>[^<]*<\/command-message>\s*<command-name>\/?([^<]+)<\/command-name>/;
/** The lines worth reading in full: most of a transcript is words and files. */
const CLAUDE_LINE = /"name":\s*"(?:mcp__|Skill"|ReadMcpResource)|"tool_result"|<command-name>|"type":\s*"user"|"(?:deferred_tools_delta|mcp_instructions_delta|skill_listing|mcp_resource)"/;
/** Claude's own models; a conversation on your own endpoint names that one's. */
const CLAUDES = /claude|<synthetic>/i;

export const readClaudeLine: LineReader = (line, place, { servers, you }) => {
  const d = CLAUDE_LINE.test(line) ? parse(line) : undefined;
  const at = Date.parse(text(d?.timestamp) ?? '');
  if (!d || Number.isNaN(at)) return { place, events: [] };
  let now: TranscriptPlace = text(d.cwd) ? { ...place, cwd: text(d.cwd)! } : place;
  const content = record(d.message)?.content;
  const blocks = Array.isArray(content) ? content.map(record).filter((b): b is Json => Boolean(b)) : [];
  const events: TranscriptEvent[] = [];
  if (d.type === 'attachment') {
    const attachment = record(d.attachment) ?? {};
    const loaded = loadedOf(attachment, at, servers);
    if (loaded) events.push({ type: 'loaded', loaded });
    // A resource you named in your message (`@docs:file://x`).
    const resource = attachment.type === 'mcp_resource' && text(attachment.server) ? resourceCapability(text(attachment.server)!) : undefined;
    if (resource) events.push({ type: 'use', call: timedKey(at, resource.id), capability: resource, at, end: {} });
  } else if (d.type === 'assistant') {
    const local = onLocalModel(d);
    for (const b of blocks) {
      const id = text(b.id);
      const capability = b.type === 'tool_use' && id && text(b.name) ? capabilityOf(text(b.name)!, record(b.input), servers) : undefined;
      if (!id || !capability) continue;
      const call = local ? localCall(at, id, capability) : id;
      if (local) now = { ...now, open: { ...now.open, [id]: call } };
      events.push({ type: 'use', call, capability, at, ...(local ? { local: id } : {}) });
    }
  } else if (d.type === 'user') {
    for (const b of blocks) {
      const id = b.type === 'tool_result' ? text(b.tool_use_id) : undefined;
      if (!id) continue;
      const { [id]: kept, ...open } = now.open ?? {};
      if (kept) now = { ...now, open };
      events.push({ type: 'end', call: kept ?? id, at, size: resultText(b.content).length, failed: b.is_error === true });
    }
    const said = wordsOf(typeof content === 'string' ? content : blocks.filter((b) => b.type === 'text'));
    const prompt = text(d.promptId);
    if (d.isSidechain === true) {
      // In a file of its own (before that: among the lines of the turn that started it).
      if (prompt && place.parent) now = { ...now, theirs: place.theirPrompts?.includes(prompt) ?? true };
    } else {
      // A note that Claude Code writes by itself goes on with the turn.
      if (said && d.isMeta !== true && d.isCompactSummary !== true) now = turnOf(now, askerOf(said, you) ?? (d.entrypoint === 'cli' ? 'you' : undefined));
      if (now.theirs && prompt && !now.theirPrompts?.includes(prompt)) now = { ...now, theirPrompts: [...(now.theirPrompts ?? []), prompt] };
    }
    const name = said && TYPED_SKILL.exec(said)?.[1]?.trim();
    const capability = !name || CLAUDE_BUILT_INS.has(name) ? undefined : name.startsWith('mcp__') ? promptCapability(name, servers) : skillCapability(name);
    // A continued conversation copies its lines to a new file with their times: the time is the key.
    if (capability) events.push({ type: 'use', call: skillKey(String(at), capability.name), capability, at, end: {} });
  }
  return { place: now, events };
};

/** Whether a line of Claude Code's is the answer of a model of your own. */
export function onLocalModel(line: Json): boolean {
  const model = text(record(line.message)?.model);
  return model !== undefined && !CLAUDES.test(model);
}

/** The key of a call of such a model, which may give the same id again. */
export const localCall = (at: number, id: string, capability: Pick<Capability, 'id'>): string => timedKey(at, `${id} ${capability.id}`);

/** The same conversation with a new turn: of yours, or of someone else. */
const turnOf = (place: TranscriptPlace, asker: 'you' | 'other' | undefined): TranscriptPlace => (asker === undefined ? place : asker === 'you' ? { ...place, theirs: false } : { ...place, theirs: true, mixed: true });

const CODEX_LINE = /"(?:session_meta|turn_context|task_started|mcp_tool_call_end|item_completed|function_call|function_call_output|user_message)"|<skill>|Request from |"custom_tool_call".*SKILL\.md/;

export const readCodexLine: LineReader = (line, place, using) => {
  const d = CODEX_LINE.test(line) ? parse(line) : undefined;
  const p = record(d?.payload);
  if (!d || !p) return { place, events: [] };
  const at = Date.parse(text(d.timestamp) ?? '');
  if (d.type === 'session_meta' || d.type === 'turn_context') return { place: { ...placeFrom(place, text(p.cwd), text(p.turn_id)), ...(p.history_mode === 'paginated' ? { items: true } : {}), ...(p.originator === 'beluga' ? { beluga: true } : {}), ...(parentOf(p) ? { parent: parentOf(p)! } : {}) }, events: [] };
  if (Number.isNaN(at)) return { place, events: [] };
  if (d.type === 'event_msg') {
    if (p.type === 'task_started') return { place: placeFrom(place, undefined, text(p.turn_id)), events: [] };
    const said = p.type === 'user_message' ? text(p.message) : p.type === 'item_completed' && record(p.item)?.type === 'UserMessage' ? wordsOf(record(p.item)!.content) : undefined;
    if (said) return { place: turnOf(place, askerOf(said, using.you) ?? (place.beluga ? undefined : 'you')), events: [] };
    if (p.type === 'item_completed' && record(p.item)?.type === 'CommandExecution') return { place, events: commandReads(record(p.item)!, placeFrom(place, undefined, text(p.turn_id)), at, using) };
    const event = p.type === 'mcp_tool_call_end' ? codexMcpEnd(p, at) : p.type === 'item_completed' ? codexItem(record(p.item), at) : undefined;
    return { place, events: event ? [event] : [] };
  }
  if (d.type !== 'response_item') return { place, events: [] };
  const call = text(p.call_id);
  if (p.type === 'function_call' && call) {
    const name = text(p.name) ?? '';
    // Codex reads a resource with a tool of its own: which server's is in what it asks for.
    const capability = capabilityOf(codexToolName(text(p.namespace), name), name === 'read_mcp_resource' ? parse(text(p.arguments) ?? '') : undefined, using.servers);
    return { place, events: capability ? [{ type: 'use', call, capability, at }] : readsOf(askedCommands(p), place, at, using) };
  }
  if (p.type === 'custom_tool_call') return { place, events: readsOf(scriptCommands(text(p.input) ?? ''), place, at, using) };
  if (p.type === 'function_call_output' && call) {
    const output = record(p.output);
    return { place, events: [{ type: 'end', call, at, size: resultText(output ? output.content : p.output).length, failed: output?.success === false }] };
  }
  if (p.type === 'message' && p.role === 'user' && Array.isArray(p.content)) {
    // Codex puts notes of its own here too: only a line of Beluga's says whose turn it is.
    const asker = askerOf(wordsOf(p.content) ?? '', using.you);
    const turn = text(record(p.internal_chat_message_metadata_passthrough)?.turn_id) ?? place.turn ?? String(at);
    const events = p.content.flatMap((c): TranscriptEvent[] => {
      const [, name, file] = /^\s*<skill>\s*<name>([^<]+)<\/name>(?:\s*<path>([^<]+)<\/path>)?/.exec(text(record(c)?.text) ?? '') ?? [];
      return name ? [{ type: 'skill', name, ...(file ? { file } : {}), turn, at }] : [];
    });
    return { place: turnOf(place, asker), events };
  }
  return { place, events: [] };
};

/** The conversation that started this one as its sub-agent. */
const parentOf = (p: Json): string | undefined => text(p.parent_thread_id) ?? text(record(record(record(p.source)?.subagent)?.thread_spawn)?.parent_thread_id);

const placeFrom = (place: TranscriptPlace, cwd: string | undefined, turn: string | undefined): TranscriptPlace => ({ ...place, ...(cwd ? { cwd } : {}), ...(turn ? { turn } : {}) });

/** Codex keeps an MCP tool's server apart (`namespace: "mcp__context7"`, with or without the last `__`), or in the name in older ones. */
const codexToolName = (namespace: string | undefined, name: string): string => (namespace?.startsWith('mcp__') ? `${namespace.replace(/_+$/, '')}__${name.replace(/^_+/, '')}` : name);

function codexMcpEnd(p: Json, at: number): TranscriptEvent | undefined {
  const invocation = record(p.invocation);
  const result = record(p.result);
  const ok = record(result?.Ok);
  return codexUse(text(p.call_id), invocation, p.duration, at, ok ? { size: resultText(ok.content).length, failed: ok.isError === true || ok.is_error === true } : { size: text(result?.Err)?.length ?? 0, failed: true });
}

function codexItem(item: Json | undefined, at: number): TranscriptEvent | undefined {
  if (item?.type !== 'McpToolCall') return undefined;
  const result = record(item.result);
  const error = text(record(item.error)?.message);
  return codexUse(text(item.id), item, item.duration, at, { size: error?.length ?? resultText(result?.content).length, failed: item.status === 'failed' });
}

function codexUse(call: string | undefined, named: Json | undefined, duration: unknown, at: number, end: { size: number; failed: boolean }): TranscriptEvent | undefined {
  const capability = toolCapability(text(named?.server) ?? '', text(named?.tool) ?? '');
  if (!call || !capability) return undefined;
  const d = record(duration);
  const ms = d ? Number(d.secs ?? 0) * 1000 + Number(d.nanos ?? 0) / 1e6 : undefined;
  return { type: 'use', call, capability, at: at - (ms ?? 0), end: { ...end, ...(ms !== undefined ? { ms } : {}) } };
}

type Command = { readonly command: string | readonly string[]; readonly cwd?: string };

/** The SKILL.md files a command Codex ran opened, when it worked. */
function commandReads(item: Json, place: TranscriptPlace, at: number, using: ReadWith): TranscriptEvent[] {
  const command = Array.isArray(item.command) ? item.command.filter((w): w is string => typeof w === 'string') : text(item.command);
  if (!command || item.status !== 'completed' || (item.exit_code ?? 0) !== 0) return [];
  return readsOf([{ command, ...(text(item.cwd) ? { cwd: folderOf(text(item.cwd)!) } : {}) }], { ...place, items: false }, at, using);
}

function readsOf(commands: readonly Command[], place: TranscriptPlace, at: number, using: ReadWith): TranscriptEvent[] {
  if (place.items) return [];
  const files = commands.flatMap((c) => skillFilesRead(c.command, { cwd: c.cwd ?? place.cwd ?? using.home, home: using.home }));
  return files.map((file) => ({ type: 'skill', file, turn: place.turn ?? String(at), at }));
}

/** The command a shell call asks for: `exec_command` {cmd, workdir}, or the older `shell` {command: [...], workdir}. */
function askedCommands(p: Json): Command[] {
  const args = parse(text(p.arguments) ?? '');
  const command = text(args?.cmd) ?? text(args?.command) ?? (Array.isArray(args?.command) ? args.command.filter((w): w is string => typeof w === 'string') : undefined);
  return command ? [{ command, ...(text(args?.workdir) ? { cwd: text(args?.workdir)! } : {}) }] : [];
}

/** The commands a script of Codex's runs: `tools.exec_command({cmd:"…"})`. */
function scriptCommands(script: string): Command[] {
  return [...script.matchAll(/\bcmd"?\s*:\s*("(?:[^"\\]|\\.)*")/g)].flatMap((m) => {
    try {
      return [{ command: JSON.parse(m[1]!) as string }];
    } catch {
      return [];
    }
  });
}

function folderOf(cwd: string): string {
  try {
    return cwd.startsWith('file:') ? fileURLToPath(cwd) : cwd;
  } catch {
    return cwd;
  }
}
