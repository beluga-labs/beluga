import { normalizeServer } from '../../mcp-apps/domain/tool-name.js';

/**
 * The owner's own rules on a tool, from Claude Code's settings and Codex's. An agent that calls a
 * tool through Beluga's search shows its own program another name, so that program no longer applies
 * them: Beluga does. Pure.
 */

/** Claude Code's permission rules that name MCP tools or skills: `mcp__x`, `mcp__x__*`, `mcp__x__y(…)`, `Skill(name)`. */
export interface PermissionRules {
  readonly deny: readonly string[];
  readonly ask: readonly string[];
  readonly allow: readonly string[];
}
export const NO_RULES: PermissionRules = { deny: [], ask: [], allow: [] };

/** When Codex asks before a tool: always, never, when it writes, or by what the tool says of itself. */
export type ApprovalMode = 'auto' | 'prompt' | 'writes' | 'approve';
export interface ToolApprovals {
  readonly all?: ApprovalMode;
  readonly tools: Readonly<Record<string, ApprovalMode>>;
}

/** `deny`: never runs. `ask`: the owner is asked, also where Beluga wouldn't. `allow`: the owner said it needs no question. */
export type Rule = 'deny' | 'ask' | 'allow';

/**
 * What Claude Code's rules say of an MCP tool: the strictest one that names it. A rule on some of its
 * uses counts for all of them, except to allow. To allow, it must also name the whole server: Claude
 * Code warns about `mcp__*` or `mcp__lin*` there, and ignores it.
 */
export function ruleOnTool(rules: PermissionRules, server: string, tool: string): Rule | undefined {
  const base = `mcp__${normalizeServer(server)}`;
  const names = [base, `${base}__${normalizeServer(tool)}`, `${base}__${tool}`];
  // `mcp__a__b` is the tool b of a, never the whole of a server called a__b.
  const yes = (rule: string): boolean => !rule.includes('(') && !base.slice('mcp__'.length).includes('__') && (!rule.includes('*') || rule.startsWith(`${base}__`));
  return strictest(rules, (rule, allow) => (!allow || yes(rule.trim())) && names.some((n) => matches(rule.replace(/\(.*\)$/s, '').trim(), n)));
}

/** What they say of a skill: `Skill`, `Skill(deploy)`, `Skill(deploy:*)`, `Skill(deploy *)`. */
/** `also`: the skill's other name. A no or a question there counts, a yes is for the name its agent lists. */
export function ruleOnSkill(rules: PermissionRules, skill: string, also?: string): Rule | undefined {
  return strictest(rules, (rule, allow) => {
    const [, named] = /^Skill(?:\((.*)\))?$/s.exec(rule.trim()) ?? [];
    if (!/^Skill\b/.test(rule.trim())) return false;
    if (named === undefined) return true;
    const name = named.trim().replace(/(?::| )\*$/, '');
    return allow ? name === skill : matches(name, skill) || (also !== undefined && matches(name, also));
  });
}

/** Whether Codex itself would ask before this tool: its setting for the tool, else for the server, else what the tool says of itself. */
export function codexAsks(approvals: ToolApprovals | undefined, tool: string, says: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean; readonly openWorldHint?: boolean } | undefined): Rule | undefined {
  const mode = approvals?.tools[tool] ?? approvals?.all ?? 'auto';
  if (mode === 'prompt') return 'ask';
  if (mode === 'approve') return 'allow';
  if (says?.destructiveHint === true) return undefined;
  if (says?.readOnlyHint === true || (mode === 'auto' && says?.destructiveHint === false && says.openWorldHint === false)) return 'allow';
  return undefined;
}

function strictest(rules: PermissionRules, hit: (rule: string, allow: boolean) => boolean): Rule | undefined {
  if (rules.deny.some((r) => hit(r, false))) return 'deny';
  if (rules.ask.some((r) => hit(r, false))) return 'ask';
  return rules.allow.some((r) => hit(r, true)) ? 'allow' : undefined;
}

const matches = (pattern: string, name: string): boolean => new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's').test(name);
