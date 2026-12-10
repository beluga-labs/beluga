import { isSearchTool, realCall, SEARCH_SUITE } from '../../shared/capability-calls.js';
import { splitMcpToolName } from '../../mcp-apps/domain/tool-name.js';

/**
 * A capability: one MCP tool, one skill or one Beluga tool. Its id is the same whatever agent
 * used it, so one server's tool called by Claude, Codex and an ACP agent adds up. Pure.
 */

export type CapabilityKind = 'mcp' | 'skill' | 'beluga';

export interface Capability {
  /** `mcp:<server>/<tool>`, `beluga:<server>/<tool>` or `skill:<name>`, names folded (see fold). */
  readonly id: string;
  readonly kind: CapabilityKind;
  /** The server as its agent names it; none for a skill. */
  readonly server?: string;
  /** The tool's or the skill's name. */
  readonly name: string;
}

/** Tool and skill names: never free text (an ACP agent may title a call with words of the prompt). */
const NAME = /^[\w.:@/-]{1,128}$/;
const SERVER = /^[\w.:@/ -]{1,100}$/;
/** Beluga's own servers (mcp__beluga__…, mcp__beluga_board__…), as every runtime names them. */
const BELUGA_SERVER = /^beluga(_[a-z]+)*$/;
/** What an ACP runtime puts where the server goes when it doesn't know it: the rest is the agent's own word for the tool. */
const STAND_INS = ['acp', 'opencode', 'copilot', 'antigravity'];

/** A name with every run of other characters as one `_`: agents write `parallel-search` and `parallel_search` for one server. */
export const fold = (name: string): string => name.replace(/[^a-zA-Z0-9]+/g, '_');

/** The capability a tool call uses, or undefined: one of the agent's own tools, or a name that can't be told apart from text. */
export function capabilityOf(called: string, given: Readonly<Record<string, unknown>> | undefined, servers: readonly string[] = []): Capability | undefined {
  // The search's own tools are how an agent gets to one: the one it got to counts.
  const { name: tool, input } = isSearchTool(called) ? realCall(called, given) : { name: called, input: given };
  if (isSearchTool(tool)) return undefined;
  if (tool === 'Skill') return typeof input?.skill === 'string' ? skillCapability(input.skill) : undefined;
  const split = splitTool(tool, servers);
  return split ? toolCapability(split.server, split.tool) : undefined;
}

export function toolCapability(server: string, tool: string): Capability | undefined {
  if (!SERVER.test(server) || !NAME.test(tool)) return undefined;
  const kind = BELUGA_SERVER.test(server) ? 'beluga' : 'mcp';
  return { id: `${kind}:${fold(server)}/${fold(tool)}`, kind, server, name: tool };
}

export function skillCapability(name: string): Capability | undefined {
  const bare = name.trim().replace(/^\/+/, '');
  return NAME.test(bare) ? { id: `skill:${fold(bare)}`, kind: 'skill', name: bare } : undefined;
}

/** The server and tool of a call named `mcp__…`: by the servers known here first, else up to the first `__`. */
function splitTool(name: string, servers: readonly string[]): { readonly server: string; readonly tool: string } | undefined {
  if (!name.startsWith('mcp__')) return undefined;
  const known = splitMcpToolName(name, servers);
  if (known) return known;
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  if (!server || !tool) return undefined;
  if (!STAND_INS.includes(server)) return { server, tool };
  return splitTool(tool, servers) ?? splitLoose(tool, servers);
}

/** `context7_query_docs`, `mcp_context7_query-docs`, `context7/query-docs`: an ACP agent's name for a known server's tool. The longest server wins. */
function splitLoose(name: string, servers: readonly string[]): { readonly server: string; readonly tool: string } | undefined {
  for (const server of [...servers].sort((a, b) => fold(b).length - fold(a).length)) {
    const parts = server.split(/[^a-zA-Z0-9]+/).filter(Boolean);
    if (!parts.length) continue;
    const tool = new RegExp(`^(?:mcp_+)?${parts.join('[^a-zA-Z0-9]+')}[^a-zA-Z0-9]+(.+)$`).exec(name)?.[1];
    if (tool) return { server, tool };
  }
  return undefined;
}
