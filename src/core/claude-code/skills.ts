import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { type ClaudeSkill, notOnCodex } from '../../shared/skills.js';
import { readSkillFile, type SkillSource, staysIn } from './skill-path.js';

/**
 * The skills and custom commands Claude Code can use in a folder, for the message box's / list
 * (BLG-217): the project's own (.claude/skills, .claude/commands), yours (~/.claude/…), and those
 * of your enabled plugins ("plugin:name"). Each with its description, read from the file's
 * frontmatter (or a command's first line). Read on demand; nothing is kept.
 */

/** Skills listed at most (a big plugin set stays a list you can move through). */
const MAX_SKILLS = 400;

/** A file's frontmatter fields we read (`name`, `description`), and the first line of its body. */
export function frontmatter(text: string): { readonly fields: Readonly<Record<string, string>>; readonly firstLine: string } {
  const fields: Record<string, string> = {};
  let body = text;
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (m) {
    body = text.slice(m[0].length);
    for (const line of m[1]!.split(/\r?\n/)) {
      const kv = /^([\w-]+):\s*(.*)$/.exec(line);
      if (kv) fields[kv[1]!.toLowerCase()] = kv[2]!.trim().replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  const firstLine = body.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) ?? '';
  return { fields, firstLine };
}

/** What of a skill doesn't reach Codex, for the / list (see ClaudeSkill.onCodex). */
const codexNote = (fields: Readonly<Record<string, string>>): { onCodex?: string } => {
  const lost = notOnCodex(fields);
  return lost.length ? { onCodex: `Not on Codex: ${lost.join(', ')}` } : {};
};

const short = (text: string): string => (text.length > 160 ? `${text.slice(0, 157).trimEnd()}…` : text);

async function list(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => !e.name.startsWith('.')).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  } catch {
    return [];
  }
}

/** The file, whole. In your own folders every link is yours to make; a project's and a plugin's must stay in it (skill-path.ts). */
async function readWhole(source: SkillSource): Promise<{ readonly file: string; readonly text: string } | undefined> {
  if (source.from) return readSkillFile(source);
  return readFile(source.file, 'utf8').then((text) => ({ file: source.file, text }), () => undefined);
}

const read = async (source: SkillSource): Promise<string | undefined> => (await readWhole(source))?.text.slice(0, 8192);

/** The project whose links must stay in it, for the skills of its `.claude`: none when that is your own folder (a run in ~). */
export const insideOf = (project: string, home: string): string | undefined => (path.resolve(project, '.claude') === path.resolve(home) ? undefined : project);

const sourceIn = (dir: string, kind: SkillSource['kind'], inside: string | undefined, ...file: string[]): SkillSource => {
  const folder = path.join(dir, `${kind}s`);
  return { file: path.join(folder, ...file), kind, ...(inside === undefined ? {} : { from: { folder, inside } }) };
};

/** One skill or command file as the / list names it (a skill's frontmatter `name`, a command's file name). */
interface Entry {
  readonly name: string;
  readonly kind: 'skill' | 'command';
  readonly source: SkillSource;
  readonly text: string;
}

/** `<dir>/skills/<name>/SKILL.md` and `<dir>/commands/**\/<name>.md` (commands one folder deep). `inside`: the project or plugin they must stay in. */
async function entries(dir: string, inside: string | undefined): Promise<Entry[]> {
  const out: Entry[] = [];
  const here = async (...folder: string[]): Promise<string[]> => (inside === undefined || (await staysIn(inside, path.join(dir, ...folder))) ? list(path.join(dir, ...folder)) : []);
  for (const entry of await here('skills')) {
    if (!entry.endsWith('/')) continue;
    const source = sourceIn(dir, 'skill', inside, entry, 'SKILL.md');
    const text = await read(source);
    if (text === undefined) continue;
    out.push({ name: frontmatter(text).fields.name || entry.slice(0, -1), kind: 'skill', source, text });
  }
  const commands = async (sub: string): Promise<void> => {
    for (const entry of await here('commands', sub)) {
      if (entry.endsWith('/')) {
        if (!sub) await commands(entry);
        continue;
      }
      if (!entry.endsWith('.md')) continue;
      const source = sourceIn(dir, 'command', inside, sub, entry);
      const text = await read(source);
      if (text !== undefined) out.push({ name: entry.slice(0, -3), kind: 'command', source, text });
    }
  };
  await commands('');
  return out;
}

async function scan(dir: string, source: ClaudeSkill['source'], prefix = '', inside?: string): Promise<ClaudeSkill[]> {
  return (await entries(dir, inside)).map((e) => {
    const { fields, firstLine } = frontmatter(e.text);
    return { name: `${prefix}${e.name}`, description: short(fields.description || firstLine), kind: e.kind, source, ...(e.kind === 'command' && fields['argument-hint'] ? { args: fields['argument-hint'] } : {}), ...codexNote(fields) };
  });
}

/** Your enabled plugins' folders, with their names (installed_plugins.json, minus those settings.json turns off). */
export async function plugins(home: string): Promise<Array<{ name: string; dir: string }>> {
  // Whole files: both easily pass read()'s 8 KB, and a cut one parses as nothing (no plugins at all).
  const whole = (file: string): Promise<string> => readFile(file, 'utf8').catch(() => '{}');
  try {
    const installed = JSON.parse(await whole(path.join(home, 'plugins', 'installed_plugins.json'))) as { plugins?: Record<string, Array<{ installPath?: string }>> };
    const settings = JSON.parse(await whole(path.join(home, 'settings.json'))) as { enabledPlugins?: Record<string, boolean> };
    const enabled = settings.enabledPlugins;
    return Object.entries(installed.plugins ?? {})
      .filter(([id]) => !enabled || enabled[id] === true)
      .flatMap(([id, installs]) => {
        const dir = installs.at(-1)?.installPath;
        return dir ? [{ name: id.split('@')[0]!, dir }] : [];
      });
  } catch {
    return [];
  }
}

/** Everything Claude Code can use in `cwd`, the project's first (they win a name clash), then yours, then plugins'. */
export async function listSkills(cwd: string | undefined, home: string): Promise<ClaudeSkill[]> {
  const found = [
    ...(cwd ? await scan(path.join(cwd, '.claude'), 'project', '', insideOf(cwd, home)) : []),
    ...(await scan(home, 'user')),
    ...(await Promise.all((await plugins(home)).map((p) => scan(p.dir, 'plugin', `${p.name}:`, p.dir)))).flat(),
  ];
  const seen = new Set<string>();
  return found
    .filter((s) => /^[\w.:-]+$/.test(s.name) && !seen.has(s.name) && Boolean(seen.add(s.name)))
    .slice(0, MAX_SKILLS);
}

/** A folder of skills and commands; `inside`: what its links must not leave (unset: your own). */
interface Place {
  readonly dir: string;
  readonly source: ClaudeSkill['source'];
  readonly inside?: string;
}

/** One skill or command found by name, with its file, frontmatter and body (for a runtime that expands them itself). */
export interface FoundSkill {
  readonly kind: 'skill' | 'command';
  readonly source: ClaudeSkill['source'];
  readonly file: string;
  /** The folder it's from: the project's .claude, yours, or the plugin's (its ${CLAUDE_PLUGIN_ROOT}). */
  readonly dir: string;
  readonly fields: Readonly<Record<string, string>>;
  /** The text after the frontmatter. */
  readonly body: string;
  /** Its file whole, frontmatter too, read now. */
  readonly whole: () => Promise<{ readonly file: string; readonly text: string } | undefined>;
}

/**
 * `name` as `/name` means it in `cwd` (the project's first, then yours, then a plugin's
 * `plugin:name`), the same order as listSkills. `folder:name` with no such plugin: a command in a
 * subfolder (commands/folder/name.md). Undefined: no such skill or command.
 */
export async function findSkill(name: string, cwd: string | undefined, home: string): Promise<FoundSkill | undefined> {
  if (!/^[\w.:-]+$/.test(name)) return undefined;
  const [plugin, inPlugin] = name.includes(':') ? (name.split(':', 2) as [string, string]) : [undefined, name];
  const inProject = cwd && insideOf(cwd, home);
  const own: Place[] = [...(cwd ? [{ dir: path.join(cwd, '.claude'), source: 'project' as const, ...(inProject ? { inside: inProject } : {}) }] : []), { dir: home, source: 'user' as const }];
  const dirs = plugin ? (await plugins(home)).filter((p) => p.name === plugin).map((p) => ({ dir: p.dir, source: 'plugin' as const, inside: p.dir })) : own;
  const found = ({ dir, source }: Place, at: SkillSource, text: string): FoundSkill => ({ kind: at.kind, source, file: at.file, dir, whole: () => readWhole(at), fields: frontmatter(text).fields, body: text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '') });
  for (const place of dirs) {
    const { dir, inside } = place;
    for (const at of [sourceIn(dir, 'skill', inside, inPlugin, 'SKILL.md'), sourceIn(dir, 'command', inside, `${inPlugin}.md`)]) {
      const text = await read(at);
      if (text !== undefined) return found(place, at, text);
    }
    // Named as the / list names it: a skill by its frontmatter name, a command in a subfolder.
    const listed = (await entries(dir, inside)).find((e) => e.name === inPlugin);
    if (listed) return found(place, listed.source, listed.text);
  }
  // "git:sync" where no plugin is called git: commands/git/sync.md, the project's then yours.
  if (plugin && /^[\w.-]+$/.test(plugin)) {
    for (const place of own) {
      const at = sourceIn(place.dir, 'command', place.inside, plugin, `${inPlugin}.md`);
      const text = await read(at);
      if (text !== undefined) return found(place, at, text);
    }
  }
  return undefined;
}

/**
 * A command's text with its arguments put in, as Claude Code does: $ARGUMENTS, $1…, and
 * ${CLAUDE_PLUGIN_ROOT} (`root`, a plugin's folder); the arguments are appended when it names none.
 */
export function fillArguments(body: string, args: string, root?: string): string {
  const parts = args.split(/\s+/).filter(Boolean);
  const named = /\$ARGUMENTS|\$\d/.test(body);
  const rooted = root ? body.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, root) : body;
  const filled = rooted.replace(/\$ARGUMENTS/g, args).replace(/\$(\d)/g, (_m, n: string) => parts[Number(n) - 1] ?? '');
  return named || !args ? filled.trim() : `${filled.trim()}\n\n${args}`;
}
