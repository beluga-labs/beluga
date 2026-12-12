/**
 * The three tools an agent finds and uses everything else with, once you switched to the search
 * (src/capabilities/desk.ts), and which real tool a call through them is. Browser-safe. Pure.
 */

/** Their server: `mcp__beluga_tools__find`, `…read_skill`, `…call`. */
export const SEARCH_SUITE = 'beluga_tools';
export const FIND_TOOL = `mcp__${SEARCH_SUITE}__find`;
export const READ_SKILL_TOOL = `mcp__${SEARCH_SUITE}__read_skill`;
export const CALL_TOOL = `mcp__${SEARCH_SUITE}__call`;

export interface ToolCall {
  readonly name: string;
  readonly input: Record<string, unknown>;
}

/** A tool's full name, never free text an agent put there. */
const FULL_NAME = /^mcp__[\w-]+__[\w-]+$/;

/**
 * The real tool behind a call, for what is shown and kept: a step, its title, a trace, the record of
 * uses. A call through `call` is the tool it names, reading a skill is Claude Code's own Skill. Any
 * other call is itself. Whether it may run is never decided on this (RunTools.judge does).
 */
export function realCall(name: string, input: Readonly<Record<string, unknown>> = {}): ToolCall {
  if (name === READ_SKILL_TOOL && typeof input.name === 'string') return { name: 'Skill', input: { skill: input.name, ...(typeof input.arguments === 'string' && input.arguments ? { args: input.arguments } : {}) } };
  if (name === CALL_TOOL && typeof input.tool === 'string' && FULL_NAME.test(input.tool) && !isSearchTool(input.tool)) return { name: input.tool, input: argumentsOf(input) };
  return { name, input: { ...input } };
}

/** The arguments of a call: some models write them as text. */
export function argumentsOf(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const given = typeof input.arguments === 'string' ? parsed(input.arguments) : input.arguments;
  return given && typeof given === 'object' && !Array.isArray(given) ? { ...(given as Record<string, unknown>) } : {};
}

export const isSearchTool = (name: string): boolean => name.startsWith(`mcp__${SEARCH_SUITE}__`);

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
