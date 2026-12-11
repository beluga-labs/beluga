import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import type { JsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { ToolDef, ToolSuite } from '../agent/tool-kit.js';
import type { AgentLimits, CapabilityDesk, JudgedCall, StandsIn } from '../agent/types.js';
import { argumentsOf, CALL_TOOL, FIND_TOOL, isSearchTool, READ_SKILL_TOOL, realCall, SEARCH_SUITE, type ToolCall } from '../shared/capability-calls.js';
import { readSkillFile } from '../core/claude-code/skill-path.js';
import { normalizeServer } from '../mcp-apps/domain/tool-name.js';
import { headOf } from './adapters/skill-files.js';
import type { CatalogEntry, RunCatalog } from './catalog.js';
import { skillText } from './domain/skill-text.js';
import { alwaysVisible } from './domain/visible.js';

/**
 * What the three search tools do for one run (agent/capability-tools.ts): find a tool or a skill,
 * read a skill, call a tool. A call goes to the real tool, and `judge` says which one it is and what
 * the owner's own settings say of it, for the gate that decides before anything runs.
 */

export interface DeskDeps {
  readonly catalog: RunCatalog;
  /** The Beluga tools of this run, whole. */
  readonly suites: Readonly<Record<string, ToolSuite>>;
  /** Entry ids for these words, best first. */
  readonly rank: (words: string, entries: readonly CatalogEntry[]) => Promise<readonly string[]>;
  /** Servers whose instructions this conversation has had. The caller keeps it from run to run. */
  readonly told: Set<string>;
  readonly session?: () => string | undefined;
  /** What was done here, for the owner to see how well it goes. Never any words. */
  readonly seen?: (event: DeskEvent) => void;
}

/** `unknown`: a tool by a name this run doesn't have. `broken`: the search itself failed. */
export type DeskEvent = 'find' | 'call' | 'failed' | 'unknown' | 'broken';

const FOUND = 6;
const FOUND_MAX = 15;
const DESCRIPTION_MAX = 1_500;
const INSTRUCTIONS_MAX = 4_000;
/** Characters of schemas in one answer. What doesn't fit comes when the agent asks for that tool by its name. */
const SCHEMAS_MAX = 24_000;

const NO_SUCH_TOOL = `There is no tool with this name in this conversation, or it is turned off. Look for it with ${FIND_TOOL}.`;
const NO_SUCH_SKILL = `There is no skill with this name for you to use. Look for it with ${FIND_TOOL}.`;
/** In `told`, once the conversation heard what is left out. No server has this name. */
const LEFT_OUT = '\0skills';
const SEVERAL = `More than one account has this tool. Find it with ${FIND_TOOL}: each result says its account and the name to call.`;
const DENIED = 'The owner’s settings deny this tool.';

const NOT_THIS_AGENT = 'This agent’s own file (tools, disallowedTools) leaves this out, so it can’t use it here either. Say so in your answer.';

/** One reader for each schema: two tools may give theirs the same `$id`, and one reader would take them for one. */
const readers = new WeakMap<object, JsonSchemaValidator<unknown>>();
function readerOf(schema: object): JsonSchemaValidator<unknown> {
  const reader = readers.get(schema) ?? new AjvJsonSchemaValidator().getValidator(schema as never);
  readers.set(schema, reader);
  return reader;
}

export class Desk implements CapabilityDesk {
  readonly stands: StandsIn;

  constructor(private readonly deps: DeskDeps) {
    this.stands = deps.catalog.stands();
  }

  async find(words: string, limit = FOUND): Promise<CallToolResult> {
    const { catalog, told } = this.deps;
    this.deps.seen?.('find');
    const rules = catalog.rules();
    const entries = catalog.entries().filter((e) => !alwaysVisible(e.id) && catalog.ruleOn(e, rules) !== 'deny');
    const byId = new Map(entries.map((e) => [e.id, e]));
    const named = entries.filter((e) => catalog.nameOf(e) === words.trim());
    let ids: readonly string[] = [];
    try {
      if (!named.length) ids = await this.deps.rank(words, entries);
    } catch {
      this.deps.seen?.('broken');
      return failed(`The search does not work now. ${CALL_TOOL} still takes a tool’s exact name, and ${READ_SKILL_TOOL} a skill’s.`);
    }
    const ranked = named.length ? named : ids.flatMap((id) => byId.get(id) ?? []);
    let room = SCHEMAS_MAX;
    const results = ranked.slice(0, Math.min(limit, FOUND_MAX)).map((e) => {
      const schema = e.inputSchema && JSON.stringify(e.inputSchema);
      const fits = !schema || named.length > 0 || schema.length <= room;
      if (schema && fits) room -= schema.length;
      return {
        ...(e.kind === 'skill' ? { skill: e.name } : { tool: catalog.nameOf(e), server: e.server }),
        description: cut(e.description, DESCRIPTION_MAX),
        ...(e.kind === 'skill' ? {} : !schema ? { input: 'This server does not say. Pass what the description asks for.' } : fits ? { input_schema: e.inputSchema } : { input: 'Too long to show here: search for this exact tool name to get it.' }),
      };
    });
    const about = catalog.servers().filter((s) => s.instructions && !told.has(s.name) && results.some((r) => 'server' in r && r.server === s.name));
    for (const s of about) told.add(s.name);
    const missing = told.has(LEFT_OUT) ? [] : catalog.skillsLeftOut;
    if (missing.length) told.add(LEFT_OUT);
    const answer = {
      results,
      ...(about.length ? { servers: Object.fromEntries(about.map((s) => [s.name, cut(s.instructions!, INSTRUCTIONS_MAX)])) } : {}),
      ...(catalog.starting ? { note: 'Some servers are still starting. Search again in a moment if what you need is not here.' } : results.length ? {} : { note: 'Nothing matches. Try other words: an action and the thing it is done to.' }),
      ...(missing.length ? { skills_left_out: missing } : {}),
    };
    return { content: [{ type: 'text', text: JSON.stringify(answer) }] };
  }

  async readSkill(name: string, args = ''): Promise<CallToolResult> {
    const entry = this.deps.catalog.skill(name);
    if (!entry?.file) return failed(this.noSuchSkill());
    const read = await readSkillFile(entry.source ?? { file: entry.file, kind: 'skill' });
    if (!read) return failed('The skill’s file can’t be read, or it leads out of the skill’s own folder, its project’s repository or its plugin.');
    const { file, text: raw } = read;
    const head = headOf(raw);
    // Codex doesn't say these of its skills: only the file does.
    if (head.hidden) return failed(`Only the user can start this skill. Ask them to type /${entry.name}.`);
    if (head.hooks) return failed(`This skill brings hooks that only its own program runs. Ask the user to type /${entry.name}.`);
    const { text, folder, notes } = skillText(raw, file, args, this.deps.session?.());
    const lead = [`Skill: ${entry.name}`, `Folder: ${folder} (its scripts and files are there)`, ...(notes.length ? ['What does not apply here:', ...notes.map((n) => `- ${n}`)] : [])];
    return { content: [{ type: 'text', text: `${lead.join('\n')}\n\n${text}` }] };
  }

  private noSuchSkill(): string {
    const missing = this.deps.catalog.skillsLeftOut;
    return missing.length ? `${NO_SUCH_SKILL} Beluga leaves out: ${missing.join('; ')}.` : NO_SUCH_SKILL;
  }

  /** Runs the tool. The gate has judged it by now (`judge`). */
  async call(input: Readonly<Record<string, unknown>>, extra: unknown): Promise<CallToolResult> {
    const { catalog, seen } = this.deps;
    const found = this.target(input);
    if ('refused' in found) return failed(found.refused);
    const { entry, args } = found;
    const answer = await (async (): Promise<CallToolResult> => {
      const own = entry.kind === 'beluga' ? this.ownTool(entry) : undefined;
      if (own) return own.handler(z.object(own.inputSchema).parse(args), extra);
      return (await catalog.call(entry.id, args, (extra as { signal?: AbortSignal } | undefined)?.signal)) as CallToolResult;
    })().catch((err: unknown) => failed(err instanceof Error ? err.message : String(err)));
    seen?.(answer.isError ? 'failed' : 'call');
    return answer;
  }

  judge(name: string, input: Readonly<Record<string, unknown>>, limits?: AgentLimits): JudgedCall | undefined {
    if (name === READ_SKILL_TOOL) {
      const entry = typeof input.name === 'string' ? this.deps.catalog.skill(input.name) : undefined;
      if (!entry) return { refused: this.noSuchSkill() };
      if (limits && this.deps.catalog.keptFrom(entry, limits)) return { refused: NOT_THIS_AGENT };
      const rule = this.deps.catalog.ruleOn(entry);
      return rule === 'deny' ? { refused: 'The owner’s settings deny this skill.' } : { ...realCall(name, { ...input, name: entry.name }), ...(rule ? { rule } : {}) };
    }
    if (name !== CALL_TOOL) return undefined;
    const found = this.target(input);
    if ('refused' in found) return found;
    if (limits && this.deps.catalog.keptFrom(found.entry, limits)) return { refused: NOT_THIS_AGENT };
    const rule = this.deps.catalog.ruleOn(found.entry);
    return rule === 'deny' ? { refused: DENIED } : { name: found.name, input: found.args, ...(rule ? { rule } : {}), ...(found.entry.kind === 'mcp' ? { server: true as const } : {}) };
  }

  shown(name: string, input: Readonly<Record<string, unknown>>): ToolCall {
    if (!isSearchTool(name)) {
      if (this.behind(name)) this.deps.seen?.('unknown');
      return { name, input: { ...input } };
    }
    const real = realCall(name, input);
    const found = name === CALL_TOOL ? this.deps.catalog.callable(real.name) : undefined;
    // Another agent's name for the tool: this one's is shown, as it is what the gate asks about.
    return found && found !== 'many' ? { ...real, name: found.name } : real;
  }

  apps() {
    return this.deps.catalog.apps();
  }

  /** The tool a call names, with its arguments checked against its schema. */
  private target(input: Readonly<Record<string, unknown>>): { readonly name: string; readonly entry: CatalogEntry; readonly args: Record<string, unknown> } | { readonly refused: string } {
    const asked = typeof input.tool === 'string' ? input.tool.trim() : '';
    if (isSearchTool(asked)) return { refused: 'Call this tool directly.' };
    const found = this.deps.catalog.callable(asked);
    if (found === 'many') return { refused: SEVERAL };
    if (!found) {
      if (this.deps.catalog.skill(asked)) return { refused: `This is a skill. Read it with ${READ_SKILL_TOOL}.` };
      this.deps.seen?.('unknown');
      return { refused: NO_SUCH_TOOL };
    }
    const args = argumentsOf(input);
    const wrong = this.wrongWith(found.entry, args);
    return wrong ? { refused: `The arguments do not fit the tool’s input schema: ${wrong}. Nothing ran.` } : { name: found.name, entry: found.entry, args };
  }

  private wrongWith(entry: CatalogEntry, args: Record<string, unknown>): string | undefined {
    const own = entry.kind === 'beluga' ? this.ownTool(entry) : undefined;
    if (own) {
      const read = z.object(own.inputSchema).safeParse(args);
      return read.success ? undefined : cut(read.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; '), DESCRIPTION_MAX);
    }
    if (!entry.inputSchema) return undefined;
    try {
      const read = readerOf(entry.inputSchema)(args);
      return read.valid ? undefined : cut(read.errorMessage ?? 'they are not valid', DESCRIPTION_MAX);
    } catch {
      // A schema this reader doesn't know: the server checks its own.
      return undefined;
    }
  }

  /** A tool the agent has no copy of any more: called by its name alone, its own program doesn't know it. */
  private behind(name: string): boolean {
    const found = this.deps.catalog.callable(name);
    if (!found || found === 'many') return false;
    if (found.entry.kind === 'beluga') return !alwaysVisible(found.entry.id);
    return this.stands.servers.claude.some((server) => name.startsWith(`mcp__${normalizeServer(server)}__`));
  }

  private ownTool(entry: CatalogEntry): ToolDef | undefined {
    return entry.server === SEARCH_SUITE ? undefined : this.deps.suites[entry.server!]?.tools.find((t) => t.name === entry.name);
  }
}

const failed = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true });
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
