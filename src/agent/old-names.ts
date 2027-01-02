import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { inTodaysWords, oldTool, todaysTool } from '../shared/whale-words.js';
import { type ToolSuite, toolName } from './tool-kit.js';

/** The tools whose arguments name a whale. */
const NAMES_A_WHALE = /^(whales?|dashboard|metric)_|^factory_(un)?follow$/;

/** A call as an older chat or agent makes it (sentinel_get, `sentinel: …`), in today's names. */
export function todaysCall(name: string, args: Record<string, unknown>): { readonly name: string; readonly args: Record<string, unknown> } {
  const now = todaysTool(name);
  return { name: now, args: NAMES_A_WHALE.test(now) ? inTodaysWords(args) : args };
}

/**
 * This server also takes the names its tools had before. A call is renamed as it comes in, before
 * the server looks it up, checks its arguments or asks its gate; the old names are never listed.
 */
export function takesOldNames(server: McpServer): McpServer {
  const connect = server.connect.bind(server);
  server.connect = (transport: Transport): Promise<void> => {
    const connected = connect(transport);
    const receive = transport.onmessage;
    transport.onmessage = (message, extra) => receive?.(inTodaysCall(message), extra);
    return connected;
  };
  return server;
}

function inTodaysCall<M>(message: M): M {
  const call = message as { readonly method?: string; readonly params?: { readonly name?: unknown; readonly arguments?: Record<string, unknown> } };
  if (call.method !== 'tools/call' || typeof call.params?.name !== 'string') return message;
  const { name, args } = todaysCall(call.params.name, call.params.arguments ?? {});
  return { ...message, params: { ...call.params, name, ...(call.params.arguments ? { arguments: args } : {}) } };
}

/** For Claude Code, which looks a tool up before any server hears of it: each old full name, to today's. */
export const oldNamesOf = (suites: Readonly<Record<string, ToolSuite>>): Record<string, string> =>
  Object.fromEntries(
    Object.values(suites).flatMap((suite) =>
      suite.tools.flatMap((t) => {
        const now = toolName(suite.name, t.name);
        const old = oldTool(now);
        return old ? [[old, now]] : [];
      }),
    ),
  );
