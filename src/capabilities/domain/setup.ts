import type { ContextEstimate } from '../../shared/capabilities.js';
import type { McpServerRow } from '../../shared/mcp.js';
import { normalizeServer } from '../../mcp-apps/domain/tool-name.js';

/** What an agent has set up now, and what that puts in its context. Pure. */

export interface ToolSetup {
  readonly name: string;
  /** Characters of its description and schema. */
  readonly chars: number;
}

/** An MCP server as its agent lists it. Never leaves the daemon: `same` can hold an address with a key. */
export interface ServerSetup {
  readonly row: McpServerRow;
  readonly tools: readonly ToolSetup[];
  /** Characters of its instructions, or of its own line about itself, when its agent says. */
  readonly instructions?: number;
  /** What it connects to (its address, or its command): two servers with one are the same server. */
  readonly same?: string;
}

export interface SkillSetup {
  readonly runtime: string;
  readonly name: string;
  readonly from: 'user' | 'project' | 'plugin';
  /** Its project's or its plugin's name. */
  readonly where?: string;
  /** Characters its agent gets about it: its name and description. */
  readonly chars: number;
  /** When its file came here. */
  readonly added?: number;
}

/** How an agent gets its MCP tools (see ContextCounts). */
export type ToolLoading = 'names' | 'schemas' | 'search';

const CHARS_PER_TOKEN = 4;
export const tokensOf = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);

const nameChars = (server: string, tool: string): number => `mcp__${normalizeServer(server)}__${tool}\n`.length;

export function toolChars(server: string, tool: ToolSetup, loading: ToolLoading): number {
  if (loading === 'search') return 0;
  return nameChars(server, tool.name) + (loading === 'schemas' ? tool.chars : 0);
}

/** What a server puts in every conversation's context. */
export function serverContext(server: string, tools: readonly ToolSetup[], instructions: number, loading: ToolLoading): ContextEstimate {
  const own = loading === 'search' ? `- ${server}: \n`.length : 0;
  // Codex puts no server instructions beside its schemas.
  const said = loading === 'schemas' ? 0 : instructions;
  return { tokens: tokensOf(own + said + tools.reduce((n, t) => n + toolChars(server, t, loading), 0)), counts: loading };
}
