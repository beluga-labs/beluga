import { canonical, type CopiedTool } from '../../agent/mcp-gateway.js';
import { normalizeServer } from '../../mcp-apps/domain/tool-name.js';
import type { Standing } from '../../shared/capabilities.js';
import { allowsTool, type McpServer } from './server.js';

/** Whether an agent reaches a server of yours through Beluga, or keeps its own copy, and why. Pure. */

/** What Beluga knows of the server now. */
export type Found = { readonly tools: readonly CopiedTool[] } | { readonly problem: 'needs-auth' | 'slow' | 'failed'; readonly words?: string };

/** How its tools compare with the agent's own copy's. 'alone': that copy gives none. */
export type Verdict = { readonly how: 'same' | 'alone' } | { readonly how: 'differs'; readonly words: string };

export function standingOf(server: McpServer, accounts: number, found: Found | undefined, verdict: Verdict | undefined): Standing {
  if (server.off) return { served: false, why: 'off' };
  if (server.reach.kind === 'unsupported') return { served: false, why: 'kept', words: server.reach.why };
  if (server.runtime === 'codex' && !/^[\w-]+$/.test(server.name)) return { served: false, why: 'kept', words: 'Codex can’t take a change for one chat to a server with this name.' };
  if (accounts > 1) return { served: false, why: 'accounts' };
  if (!found) return { served: false, why: 'checking' };
  if ('problem' in found) return { served: false, why: found.problem, ...(found.words ? { words: found.words } : {}) };
  // Nothing to use there: the agent may as well see that itself.
  if (!found.tools.length) return { served: false, why: 'no-tools' };
  if (!verdict) return { served: false, why: 'checking' };
  if (verdict.how === 'differs') return { served: false, why: 'differs', words: verdict.words };
  return { served: true, ...(verdict.how === 'alone' ? { alone: true as const } : {}) };
}

/** By name and input schema, without the tools your settings leave out: an agent may list those or not. */
export function compareTools(server: McpServer, ours: readonly CopiedTool[], theirs: readonly CopiedTool[]): Verdict {
  const [a, b] = [shapes(server, ours), shapes(server, theirs)];
  if (!b.size) return { how: 'alone' };
  const parts = [
    said('only Beluga gets', [...a.keys()].filter((n) => !b.has(n))),
    said('only the agent gets', [...b.keys()].filter((n) => !a.has(n))),
    said('other inputs for', [...a.keys()].filter((n) => b.has(n) && a.get(n) !== b.get(n))),
  ].filter(Boolean);
  return parts.length ? { how: 'differs', words: parts.join('; ') } : { how: 'same' };
}

/** What a comparison was made of: other tools need another one. */
export const shapeOf = (server: McpServer, tools: readonly CopiedTool[]): string => canonical(Object.fromEntries(shapes(server, tools)));

function shapes(server: McpServer, tools: readonly CopiedTool[]): Map<string, string> {
  return new Map(tools.filter((t) => allowsTool({ except: server.except, ...(server.only ? { only: server.only } : {}) }, t.name)).map((t) => [normalizeServer(t.name), canonical(t.inputSchema)]));
}

const NAMED = 3;
const said = (what: string, names: readonly string[]): string | undefined => (names.length ? `${what} ${names.slice(0, NAMED).join(', ')}${names.length > NAMED ? ` and ${names.length - NAMED} more` : ''}` : undefined);
