import type { McpServerRow } from './mcp.js';

/**
 * The report on your MCP servers, tools and skills in the Usage tab (src/capabilities): how often
 * each ran and what it adds to an agent's context. Browser-safe: no Node imports.
 */

/** Where a skill is from: yours, a project's, a plugin's, its agent's own, or set by your administrator. */
export type SkillFrom = 'user' | 'project' | 'plugin' | 'system' | 'admin';

export type CapabilityLevel = 'server' | 'tool' | 'skill';
export const REPORT_DAYS = [7, 30, 90] as const;
export type ReportDays = (typeof REPORT_DAYS)[number];

/** What an estimate counts: characters an agent gets at the start of a conversation, 4 to a token. */
export type ContextCounts =
  /** Claude: the names of its tools and the server's instructions (schemas come only when a tool is looked up). */
  | 'names'
  /** Codex: each tool's name, description and schema. */
  | 'schemas'
  /** Codex with its tool search: the server's line there (a tool comes only when it's looked up). */
  | 'search'
  /** A skill's name and description. */
  | 'description';

export interface ContextEstimate {
  readonly tokens: number;
  readonly counts: ContextCounts;
}

export interface CapabilityRow {
  /** Unique in the report. */
  readonly id: string;
  readonly level: CapabilityLevel;
  readonly kind: 'mcp' | 'skill' | 'beluga';
  readonly runtime: string;
  /** The server, tool or skill, as people know it. */
  readonly label: string;
  /** A tool's server. */
  readonly server?: string;
  /** In the period. */
  readonly calls: number;
  readonly errors: number;
  /** Ever. */
  readonly lastUsed?: number;
  readonly context?: ContextEstimate;
  /** A server's tools, and how many of them were used in the period. */
  readonly tools?: number;
  readonly usedTools?: number;
  /** Set up now. False: it ran, and was removed since. Unset: its agent doesn't say. */
  readonly setUp?: boolean;
  /** A skill's source, and its project's or plugin's name. */
  readonly from?: SkillFrom;
  readonly where?: string;
  readonly off?: true;
}

export interface CapabilitySuggestion {
  readonly id: string;
  readonly kind: 'unused-server' | 'unused-skill' | 'few-tools' | 'twice';
  readonly runtime: string;
  /** Its agent's name for it (what turning it off asks for). */
  readonly name: string;
  readonly label: string;
  /** Tokens each conversation would save (an estimate). */
  readonly saves: ContextEstimate;
  readonly tools?: number;
  readonly usedTools?: number;
  /** 'twice': the other one, which stays. */
  readonly twin?: string;
  /** Where it's set up, so where it's turned off. */
  readonly from: McpServerRow['from'] | SkillFrom;
  readonly where?: string;
  /** A Codex skill's file: what turning it off names. */
  readonly file?: string;
  /** Beluga can turn it off itself (Codex's servers). */
  readonly canTurnOff?: true;
}

export interface CapabilityReport {
  readonly days: ReportDays;
  /** Since when the record has all that each agent used. `short`: that's inside the period, so there's no advice for it. */
  readonly counted: ReadonlyArray<{ readonly runtime: string; readonly from: number; readonly short: boolean }>;
  /** Past conversations are still being read: more calls may come. */
  readonly importing: boolean;
  /** Your agents are being asked what they have set up. */
  readonly checking: boolean;
  /** Agents that ran here and couldn't be asked. */
  readonly unasked: readonly string[];
  readonly rows: readonly CapabilityRow[];
  readonly suggestions: readonly CapabilitySuggestion[];
  /** Servers and skills without a call, first seen inside the period: too new to judge. */
  readonly tooNew: number;
}

export type CapabilitySort = 'calls' | 'lastUsed' | 'errors' | 'context' | 'label';

export interface CapabilityFilter {
  readonly level: CapabilityLevel;
  /** A runtime's id; unset: every agent. */
  readonly runtime?: string;
  readonly words?: string;
}

/** The rows to show: those of one level, of one agent, with these words in their name or server; by `sort`, most first (names from A). */
export function pickRows(rows: readonly CapabilityRow[], filter: CapabilityFilter, sort: CapabilitySort): CapabilityRow[] {
  const words = (filter.words ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const value = (r: CapabilityRow): number => (sort === 'context' ? (r.context?.tokens ?? -1) : sort === 'lastUsed' ? (r.lastUsed ?? 0) : sort === 'label' ? 0 : r[sort]);
  return rows
    .filter((r) => r.level === filter.level && (!filter.runtime || r.runtime === filter.runtime) && words.every((w) => `${r.label} ${r.server ?? ''}`.toLowerCase().includes(w)))
    .sort((a, b) => value(b) - value(a) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/**
 * Beluga's own connections to your MCP servers (Settings › Experimental, src/capabilities): each
 * server once, whichever agents have it. Never an address, a command or a token.
 */
export interface ConnectionRow {
  /** Changes when the server, its arguments or its account does. */
  readonly id: string;
  /** Its name, with its account when there is more than one. */
  readonly name: string;
  /** Which of your agents have it, and where they have it from. */
  readonly sources: ReadonlyArray<{ readonly runtime: 'claude' | 'codex'; readonly from: 'user' | 'project' | 'plugin' | 'claude.ai'; readonly where?: string; readonly off?: true }>;
  /** Beluga's sign-in it uses. */
  readonly account?: { readonly id: string; readonly name: string };
  /** 'ready': nothing open now, and it answered last time. 'off': turned off in every agent that has it, or denied in one. */
  readonly status: 'off' | 'starting' | 'connected' | 'ready' | 'needs-auth' | 'failed';
  /** 'off' by a rule in one agent's settings: it counts for every copy of the server. */
  readonly denied?: true;
  /** Why it doesn't connect. */
  readonly error?: string;
  /** The tools your agents' settings let through. */
  readonly tools?: number;
  /** Beluga can sign in to it. */
  readonly canSignIn: boolean;
  /** A sign-in is waiting for your browser. */
  readonly signingIn?: true;
  /** Why the last sign-in didn't finish. */
  readonly signInError?: string;
}

export interface ConnectionsView {
  readonly on: boolean;
  readonly rows: readonly ConnectionRow[];
  /** Sign-ins Beluga keeps, those of servers no longer set up too. */
  readonly signIns: number;
  /** Something is still starting, or waits for your browser: ask again soon. */
  readonly busy: boolean;
}
