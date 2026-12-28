import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { normalizeServer } from '../../../mcp-apps/domain/tool-name.js';
import type { CopiedTool } from '../../mcp-gateway.js';
import type { OpenToolsSession } from './own-tools.js';

/**
 * The tools Claude Code itself gets from these servers of yours, as it would send them to the model:
 * what Beluga's gateway has to match (src/capabilities/gateway.ts). A server that gives none (it
 * failed, or wants a sign-in) has an empty list. One that still starts isn't there.
 */

const SETTLE_MS = 20_000;
const POLL_MS = 300;
const DEFINITIONS_MS = 15_000;

export async function copiedTools(open: OpenToolsSession, cwd: string, servers: NonNullable<Options['mcpServers']>, env: NodeJS.ProcessEnv): Promise<Record<string, CopiedTool[]>> {
  const names = Object.keys(servers);
  if (!names.length) return {};
  // Its connectors have nothing to compare: they stay with it.
  const session = open(cwd, servers, { ...env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' }, false);
  try {
    const until = Date.now() + SETTLE_MS;
    let statuses = await session.statuses();
    const pending = (): string[] => names.filter((n) => (statuses.find((s) => s.name === n)?.status ?? 'pending') === 'pending');
    while (pending().length && Date.now() < until) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      statuses = await session.statuses();
    }
    const starting = pending();
    const settled = names.filter((n) => !starting.includes(n));
    // With no tool at all, it would send none, and the wait for them would never end.
    const some = settled.some((n) => statuses.find((s) => s.name === n)?.tools?.length);
    const sent = some ? await within(DEFINITIONS_MS, session.definitions()) : [];
    // Two names that are written the same can't be told apart: neither is compared.
    const prefixOf = (n: string): string => `mcp__${normalizeServer(n)}__`;
    const alone = settled.filter((n) => names.filter((o) => prefixOf(o) === prefixOf(n)).length === 1);
    const owner = (tool: string): string | undefined => alone.filter((n) => tool.startsWith(prefixOf(n))).sort((a, b) => b.length - a.length)[0];
    return Object.fromEntries(alone.map((n) => [n, sent.filter((t) => owner(t.name) === n).map((t) => ({ name: t.name.slice(prefixOf(n).length), inputSchema: t.input_schema }))]));
  } finally {
    session.close();
  }
}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Claude Code took too long to say its tools.')), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
