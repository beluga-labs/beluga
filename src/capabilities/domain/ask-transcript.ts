import { capabilityOf, toolCapability } from './capability.js';
import type { AskEvent } from './ask.js';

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
      const capability = capabilityOf(name, input, servers)?.id;
      if (capability) events.push({ type: 'use', call, capability });
    }
  } else if (d.type === 'user') {
    for (const b of blocks) {
      if (b.type !== 'tool_result' || !text(b.tool_use_id) || !Array.isArray(b.content)) continue;
      const found = b.content.flatMap((c) => (record(c)?.type === 'tool_reference' ? (capabilityOf(text(record(c)!.tool_name) ?? '', undefined, servers)?.id ?? []) : []));
      if (found.length) events.push({ type: 'found', call: text(b.tool_use_id)!, capabilities: found });
    }
    const said = text(content) ?? text(blocks.find((b) => b.type === 'text')?.text);
    // Another agent wrote a sub-agent's message, and Claude Code wrote its own notes and summaries.
    if (said) events.push(saidBy(said, at, d.isSidechain === true || d.isMeta === true || d.isCompactSummary === true));
  }
  return { at, ...(text(d.cwd) ? { cwd: text(d.cwd)! } : {}), events };
};

const CODEX_LINE = /"(?:session_meta|turn_context|user_message|function_call|mcp_tool_call_end|item_completed)"/;

export const readCodexAsks: AskLineReader = (line, servers) => {
  const d = CODEX_LINE.test(line) ? parse(line) : undefined;
  const p = record(d?.payload);
  const at = Date.parse(text(d?.timestamp) ?? '');
  if (!d || !p || Number.isNaN(at)) return undefined;
  const cwd = d.type === 'session_meta' || d.type === 'turn_context' ? text(p.cwd) : undefined;
  return { at, ...(cwd ? { cwd } : {}), events: codexEvents(d, p, at, servers) };
};

function codexEvents(d: Json, p: Json, at: number, servers: readonly string[]): AskEvent[] {
  if (d.type === 'event_msg' && p.type === 'user_message' && text(p.message)) return [saidBy(text(p.message)!, at, false)];
  // The same call may be written twice, as it's asked for and as it ends: its capability counts once.
  const item = p.type === 'item_completed' ? record(p.item) : undefined;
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

const saidBy = (said: string, at: number, notYours: boolean): AskEvent => {
  const words = notYours ? undefined : ownWords(said);
  return { type: 'said', at, ...(words ? { words } : {}) };
};

/** What Beluga put before your words when it sent them (agent/prompt.ts buildPrompt). */
const WRAPPED = /^(?:Recent group chat \(context only;[\s\S]*?<\/chat>\s*)?Request from [^\n]{1,200}:\n/;
/** What Claude Code writes as a message of yours: a command, its output, a background task's end, an interruption. */
const MACHINE = /^\s*(?:<(?:command-|local-command|task-notification|bash-)|\[Request interrupted|Caveat: The messages below)/;

/** The words you typed in a message, or undefined when it has none. A typed /name already says which skill: nobody searched. */
export function ownWords(message: string): string | undefined {
  const words = message.replace(WRAPPED, '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  return words && !MACHINE.test(words) && !/^\/[\w:.-]+(?:\s|$)/.test(words) ? words : undefined;
}
