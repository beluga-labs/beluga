import { open } from 'node:fs/promises';
import type { ClaudeAnswer, ClaudeQuestion } from '../../protocol.js';
import { LARGE_CHAT_TOKENS } from '../../shared/low-bandwidth.js';
import { type ResponseUsage, contextTokens } from '../../shared/context-usage.js';

/** What the end of a session file is read of: its last answer's usage is there. */
const TAIL_BYTES = 1024 * 1024;

export const isLargeChat = (tokens: number | undefined): boolean => tokens !== undefined && tokens >= LARGE_CHAT_TOKENS;

/** Asked before a large chat is sent on a slow link. */
export const largeChatQuestion = (tokens: number): ClaudeQuestion => ({
  kind: 'question',
  questions: [
    {
      question: `Send to this large chat? It has about ${Math.round(tokens / 1000)}k tokens, and the internet is slow.`,
      header: 'Beluga',
      multiSelect: false,
      options: [
        { label: 'Send', description: '' },
        { label: 'Not now', description: '' },
      ],
    },
  ],
});

/** Send, picked or typed ("yes"). Anything else sends nothing. */
export const largeChatConfirmed = (answer: ClaudeAnswer): boolean => answer.kind === 'answers' && /^(send|yes|y|ok|okay)\b/i.test(Object.values(answer.answers)[0]?.trim() ?? '');

/** How many tokens a saved Claude Code or Codex conversation has, from the end of its file. Undefined: it doesn't say. */
export async function savedChatTokens(file: string): Promise<number | undefined> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const { buffer } = await handle.read(Buffer.alloc(length), 0, length, size - length);
    return lastTokens(buffer.toString('utf8').split('\n'));
  } finally {
    await handle.close();
  }
}

export function lastTokens(lines: readonly string[]): number | undefined {
  for (const line of [...lines].reverse()) {
    let entry: Entry;
    try {
      entry = JSON.parse(line) as Entry;
    } catch {
      continue; // Cut at the start of what was read, or not written to its end yet.
    }
    if (entry?.type === 'system' && entry.subtype === 'compact_boundary') return entry.compactMetadata?.postTokens;
    if (entry?.type === 'compacted') return undefined;
    const tokens = entry?.type === 'assistant' && !entry.isSidechain ? contextTokens(entry.message?.usage ?? undefined) : entry?.type === 'event_msg' && entry.payload?.type === 'token_count' ? entry.payload.info?.last_token_usage?.input_tokens : undefined;
    if (tokens) return tokens;
  }
  return undefined;
}

/** A line of either file, as far as it is read here. */
interface Entry {
  readonly type?: string;
  readonly subtype?: string;
  readonly isSidechain?: boolean;
  readonly compactMetadata?: { readonly postTokens?: number };
  readonly message?: { readonly usage?: ResponseUsage | null };
  readonly payload?: { readonly type?: string; readonly info?: { readonly last_token_usage?: { readonly input_tokens?: number } } | null };
}
