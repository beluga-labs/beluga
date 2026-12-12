import type { ContextEstimate, SkillFrom } from '../../shared/capabilities.js';
import type { SkillSource } from '../../core/claude-code/skill-path.js';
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
  /** The folder of the project it's set for: only conversations there get it. */
  readonly project?: string;
}

export interface SkillSetup {
  readonly runtime: string;
  readonly name: string;
  /** Another name its agent takes for it: the one its SKILL.md gives, where its folder has another. */
  readonly also?: string;
  readonly from: SkillFrom;
  /** Its project's or its plugin's name. */
  readonly where?: string;
  /** Its SKILL.md (Codex's: links followed). Kept in memory, never in the files of uses. */
  readonly file?: string;
  /** How to read that file: as it's set up, and how far its links may lead. */
  readonly source?: SkillSource;
  /** Turned off: its agent gets nothing about it. */
  readonly off?: true;
  /** All it says about itself, uncut. */
  readonly description?: string;
  /** Only you can start it, or it brings hooks only its own agent runs: never offered to an agent by Beluga. */
  readonly manual?: true;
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

/** Codex cuts a skill's description here. */
const CODEX_DESCRIPTION_MAX = 1_024;

/** Characters of a skill's line in Codex's list: its name, description and file. */
export const codexSkillChars = (name: string, description: number, file: string): number => `- ${name}:  (file: ${file})\n`.length + Math.min(CODEX_DESCRIPTION_MAX, description);
