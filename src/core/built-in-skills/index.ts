import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ClaudeSkill } from '../../shared/skills.js';
import { type FoundSkill, findSkill, frontmatter, shortDescription } from '../claude-code/skills.js';
import { belugaHome } from '../home.js';

/**
 * Skills that come with Beluga (BLG-1992): Emil Kowalski's design skills (emil/, MIT, word for word).
 * Only the person sees them, in the message box's / list. An agent hears of one only when it is
 * picked: that message then carries its text, and names a folder with its other files. They are in
 * no folder an agent loads skills from, and no prompt lists them. The same on every agent.
 */

/** The ones offered, most useful first. */
const OFFERED = ['emil-design-eng', 'prototype', 'break-ui', 'improve-animations', 'mobile-native', 'apple-design'] as const;
const CREDIT = 'Emil Kowalski, MIT';
const SOURCE = fileURLToPath(new URL('./emil/', import.meta.url));
/** In Beluga's home: the picked skills' files, where agents may read them (core/shares.ts OPEN_IN_HOME). */
export const PICKED_SKILLS_DIR = 'picked-skills';

const isOffered = (name: string): boolean => (OFFERED as readonly string[]).includes(name);

/** Where other agents than Claude Code keep skills: one of yours there wins over Beluga's too. */
const ownFolders = (cwd: string | undefined, home: string): string[] => [cwd, path.dirname(home)].flatMap((root) => (root ? [path.join(root, '.agents', 'skills'), path.join(root, '.codex', 'skills')] : []));

/** Your own skill of that name, kept for another agent: its SKILL.md. */
async function ownCopy(name: string, cwd: string | undefined, home: string): Promise<{ readonly file: string; readonly text: string } | undefined> {
  for (const dir of ownFolders(cwd, home)) {
    const file = path.join(dir, name, 'SKILL.md');
    const text = await readFile(file, 'utf8').catch(() => undefined);
    if (text !== undefined) return { file, text };
  }
  return undefined;
}

/** `found` (the project's, yours, your plugins') with Beluga's after them, minus those you have by the same name. */
export async function withBuiltInSkills(found: readonly ClaudeSkill[], cwd: string | undefined, home: string): Promise<ClaudeSkill[]> {
  const have = new Set(found.map((s) => s.name));
  const ours = await Promise.all(
    OFFERED.filter((name) => !have.has(name)).map(async (name): Promise<ClaudeSkill> => {
      const own = await ownCopy(name, cwd, home);
      const { fields, firstLine } = frontmatter(own?.text ?? (await readFile(path.join(SOURCE, name, 'SKILL.md'), 'utf8')));
      return { name, description: shortDescription(fields.description || firstLine), kind: 'skill', ...(own ? { source: 'user' } : { source: 'beluga', credit: CREDIT }) };
    }),
  );
  return [...found, ...ours.filter((s) => s.source !== 'beluga'), ...ours.filter((s) => s.source === 'beluga')];
}

/** A picked skill's files in Beluga's home, always as they ship (an agent could have changed them). → the folder. */
async function lay(name: string, root: string): Promise<{ readonly dir: string; readonly files: readonly string[] }> {
  const from = path.join(SOURCE, name);
  const names = (await readdir(from)).filter((f) => f.endsWith('.md')).sort();
  const files = new Map<string, string>();
  for (const f of names) files.set(f, await readFile(path.join(from, f), 'utf8'));
  files.set('LICENSE', await readFile(path.join(SOURCE, 'LICENSE'), 'utf8'));
  // Another version of Beluga's text is another folder: a run reading the older one keeps it.
  const key = createHash('sha256').update(JSON.stringify([...files])).digest('hex').slice(0, 12);
  const dir = path.join(root, `${name}-${key}`);
  await mkdir(dir, { recursive: true });
  for (const [f, text] of files) {
    const to = path.join(dir, f);
    if ((await readFile(to, 'utf8').catch(() => undefined)) === text) continue;
    const tmp = `${to}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(tmp, text);
      await rename(tmp, to);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }
  return { dir, files: names.filter((f) => f !== 'SKILL.md') };
}

const body = (text: string): string => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();

/** How a skill's own instructions stand beside the person's and the project's. */
const RULES = 'The message and this project’s own rules win over the skill. Other skills that it names may not be here: go on without them. Before it has you install something or send data out, ask.';

/**
 * `/name words` for a skill that comes with Beluga, as the agent gets it; undefined for any other
 * name. `pointer`: name its file in place of its text (a terminal's first prompt is an argument,
 * and Windows cuts a long one).
 */
export async function builtInSkillPrompt(name: string, args: string, cwd: string | undefined, home: string, opts: { readonly pointer?: boolean; readonly root?: string } = {}): Promise<string | undefined> {
  if (!isOffered(name)) return undefined;
  const own = await ownCopy(name, cwd, home);
  const words = args ? `\n\nThe message:\n\n${args}` : '';
  if (own) return `Use the ${name} skill, in ${path.dirname(own.file)}.${opts.pointer ? ' Read its SKILL.md first.' : ` Its instructions:\n\n${body(own.text)}`}${words}`;
  const { dir, files } = await lay(name, opts.root ?? path.join(belugaHome(), PICKED_SKILLS_DIR));
  const rest = files.length ? ` Its other files (${files.join(', ')}) are in ${dir}: read one when the instructions name it.` : '';
  const intro = `Use the ${name} skill (by Emil Kowalski, MIT), picked for this message. ${RULES}${rest}`;
  if (opts.pointer) return `${intro} Its instructions are in ${path.join(dir, 'SKILL.md')}: read that file first.${words}`;
  return `${intro}\n\n<skill name="${name}">\n${body(await readFile(path.join(SOURCE, name, 'SKILL.md'), 'utf8'))}\n</skill>${words}`;
}

/** What `/name` means for a run: a skill or command you have, else one that comes with Beluga, as its prompt. */
export async function findPicked(name: string, args: string, cwd: string, home: string): Promise<{ readonly found?: FoundSkill; readonly builtIn?: string }> {
  const found = await findSkill(name, cwd, home);
  if (found) return { found };
  const builtIn = await builtInSkillPrompt(name, args, cwd, home);
  return builtIn === undefined ? {} : { builtIn };
}
