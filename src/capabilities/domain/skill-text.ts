import path from 'node:path';
import { fillArguments, frontmatter } from '../../core/claude-code/skills.js';

/** A skill as Beluga hands it to an agent: its words filled in, and what its own program would have done besides. Pure. */

/** What a field asks of the skill's own program, and what the agent does about it here. */
const NOT_DONE: Readonly<Record<string, (value: string) => string>> = {
  'allowed-tools': (v) => `allowed-tools (${v}): not applied. These tools ask the user as they always do.`,
  'disallowed-tools': (v) => `disallowed-tools (${v}): not enforced. Do not use these tools for this skill.`,
  model: (v) => `model (${v}): not applied. You stay on your model.`,
  effort: (v) => `effort (${v}): not applied.`,
  context: (v) => (v === 'fork' ? 'context (fork): this skill is for a sub-agent. Start one with this text as its task, if you can.' : `context (${v}): not applied.`),
  agent: (v) => `agent (${v}): use this type for the sub-agent, if you have it.`,
  shell: (v) => `shell (${v}): not applied.`,
};

/** A line of the text that its own program replaces with a command's output: `` !`git status` ``. */
const COMMAND = /(?:^|\s)!`[^`\n]+`|^```!/m;

export interface SkillText {
  readonly text: string;
  readonly folder: string;
  readonly notes: readonly string[];
}

/** `file`: its SKILL.md, or a command's own file. `session`: the conversation's id, when the agent has said it. */
export function skillText(raw: string, file: string, args: string, session?: string): SkillText {
  const folder = path.dirname(file);
  const { fields } = frontmatter(raw);
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const placed = body.replace(/\$\{CLAUDE_SKILL_DIR\}/g, () => folder).replace(/\$\{CLAUDE_SESSION_ID\}/g, (whole) => session ?? whole);
  // Without arguments a `$1` is a script's own, as in awk.
  const text = args ? fillArguments(placed, args, pluginRoot(file)) : rooted(placed, pluginRoot(file)).replace(/\$ARGUMENTS\b/g, '').trim();
  const notes = Object.entries(NOT_DONE).flatMap(([field, say]) => (fields[field] !== undefined && fields[field] !== '' ? [say(fields[field]!)] : fields[field] === '' ? [say('a list')] : []));
  return { text, folder, notes: COMMAND.test(body) ? [...notes, 'Commands written as !`…`: not run. Run each one yourself and use its output there.'] : notes };
}

/** A plugin's folder: the one that holds its `skills` or `commands`. */
const pluginRoot = (file: string): string => path.dirname(path.basename(path.dirname(file)) === 'commands' ? path.dirname(file) : path.dirname(path.dirname(file)));
const rooted = (text: string, root: string): string => text.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, () => root);
