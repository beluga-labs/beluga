import type { AskEvent } from './ask.js';
import { askerOf, wordsOf } from './asker.js';
import { capabilityOf, toolCapability } from './capability.js';
import { localCall, onLocalModel } from './transcript.js';

/**
 * What a line of a past conversation says about asks: Claude Code's transcripts and Codex's rollouts.
 * A line that says nothing of the kind gives nothing. Pure.
 */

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

export interface AskLine {
  readonly at: number;
  readonly cwd?: string;
  readonly events: readonly AskEvent[];
  /** Codex says once, at the start, whether the conversation is one you type in. */
  readonly typedIn?: boolean;
}

export type AskLineReader = (line: string, servers: readonly string[]) => AskLine | undefined;

const CLAUDE_LINE = /"name":\s*"(?:mcp__|Skill"|ToolSearch")|"tool_reference"|"type":\s*"user"/;
/** A search that only names tools it already knows. */
const BY_NAME = /^\s*select:/i;

export const readClaudeAsks: AskLineReader = (line, servers) => {
  const d = CLAUDE_LINE.test(line) ? parse(line) : undefined;
  const at = Date.parse(text(d?.timestamp) ?? '');
  if (!d || Number.isNaN(at)) return undefined;
  const content = record(d.message)?.content;
  const blocks = Array.isArray(content) ? content.map(record).filter((b): b is Json => Boolean(b)) : [];
  const events: AskEvent[] = [];
  if (d.type === 'assistant') {
    for (const b of blocks) {
      const call = b.type === 'tool_use' ? text(b.id) : undefined;
      const name = text(b.name);
      if (!call || !name) continue;
      const input = record(b.input);
      const words = name === 'ToolSearch' ? text(input?.query) : undefined;
      if (words && !BY_NAME.test(words)) events.push({ type: 'search', call, at, words });
      const used = capabilityOf(name, input, servers);
      if (used) events.push({ type: 'use', call: onLocalModel(d) ? localCall(at, call, used) : call, capability: used.id });
    }
  } else if (d.type === 'user') {
    for (const b of blocks) {
      if (b.type !== 'tool_result' || !text(b.tool_use_id) || !Array.isArray(b.content)) continue;
      const found = b.content.flatMap((c) => (record(c)?.type === 'tool_reference' ? (capabilityOf(text(record(c)!.tool_name) ?? '', undefined, servers)?.id ?? []) : []));
      if (found.length) events.push({ type: 'found', call: text(b.tool_use_id)!, capabilities: found });
    }
    const said = isNote(d, blocks) ? undefined : wordsOf(typeof content === 'string' ? content : blocks.filter((b) => b.type === 'text'));
    if (said) events.push(saidBy(said, at, typedInClaude(d)));
  }
  return { at, ...(text(d.cwd) ? { cwd: text(d.cwd)! } : {}), events };
};

/**
 * What Claude Code adds in the middle of a turn: a skill's text after the skill was used, a summary of the
 * turn so far, a reminder beside a tool's result. The turn goes on, still led by the message before it.
 */
const isNote = (d: Json, blocks: readonly Json[]): boolean =>
  d.isCompactSummary === true || (d.isMeta === true && d.promptSource !== 'system' && d.origin === undefined) || blocks.some((b) => b.type === 'tool_result');

/**
 * You typed it, in Claude Code's own screen. Another agent wrote a sub-agent's message, Claude Code its
 * own notes and summaries, and a program what went in through the SDK. A line that doesn't say isn't sure.
 */
const typedInClaude = (d: Json): boolean =>
  d.entrypoint === 'cli' && d.isSidechain !== true && d.isMeta !== true && d.isCompactSummary !== true && d.promptSource !== 'system' && d.promptSource !== 'sdk' && (d.origin === undefined || record(d.origin)?.kind === 'human');

/** Codex's own screens. Beluga's runs, `codex exec` and a sub-agent's conversation have another name or source. */
const CODEX_SCREENS: readonly unknown[] = ['codex-tui', 'codex_cli_rs', 'codex_vscode'];

const CODEX_LINE = /"(?:session_meta|turn_context|user_message|function_call|mcp_tool_call_end|item_completed)"/;

export const readCodexAsks: AskLineReader = (line, servers) => {
  const d = CODEX_LINE.test(line) ? parse(line) : undefined;
  const p = record(d?.payload);
  const at = Date.parse(text(d?.timestamp) ?? '');
  if (!d || !p || Number.isNaN(at)) return undefined;
  const cwd = d.type === 'session_meta' || d.type === 'turn_context' ? text(p.cwd) : undefined;
  return { at, ...(cwd ? { cwd } : {}), ...(d.type === 'session_meta' ? { typedIn: CODEX_SCREENS.includes(p.originator) && typeof p.source === 'string' && !text(p.parent_thread_id) } : {}), events: codexEvents(d, p, at, servers) };
};

function codexEvents(d: Json, p: Json, at: number, servers: readonly string[]): AskEvent[] {
  if (d.type === 'event_msg' && p.type === 'user_message' && text(p.message)) return [saidBy(text(p.message)!, at, true)];
  // The same call may be written twice, as it's asked for and as it ends: its capability counts once.
  const item = p.type === 'item_completed' ? record(p.item) : undefined;
  if (item?.type === 'UserMessage') return [saidBy(wordsOf(item.content) ?? '', at, true)];
  const named = p.type === 'mcp_tool_call_end' ? record(p.invocation) : item?.type === 'McpToolCall' ? item : undefined;
  const asked = d.type === 'response_item' && p.type === 'function_call';
  const namespace = text(p.namespace);
  const capability = named
    ? toolCapability(text(named.server) ?? '', text(named.tool) ?? '')
    : asked
      ? capabilityOf(namespace?.startsWith('mcp__') ? `${namespace.replace(/_+$/, '')}__${(text(p.name) ?? '').replace(/^_+/, '')}` : (text(p.name) ?? ''), undefined, servers)
      : undefined;
  const call = text(p.call_id) ?? text(item?.id);
  return capability && call ? [{ type: 'use', call, capability: capability.id }] : [];
}

/**
 * Without words unless you typed them. What Beluga sent has its line with a name: also with yours, the
 * words may be Beluga's or another agent's, and only a live run knows (core/by-hand.ts).
 */
const saidBy = (said: string, at: number, typed: boolean): AskEvent => {
  const words = typed && askerOf(said, []) === undefined ? ownWords(said) : undefined;
  return { type: 'said', at, ...(words ? { words } : {}) };
};

/** What Claude Code writes as a message of yours: a command, its output, a background task's end, an interruption. */
const MACHINE = /^\s*(?:<(?:command-|local-command|task-notification|teammate-message|bash-)|\[(?:Beluga|beluga|klaud)\b|\[Request interrupted|Caveat: The messages below)/;

/** The words you typed in a message, or undefined when it has none. A typed /name already says which skill: nobody searched. */
export function ownWords(message: string): string | undefined {
  const words = message.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  return words && !MACHINE.test(words) && !/^\/[\w:.-]+(?:\s|$)/.test(words) ? words : undefined;
}
