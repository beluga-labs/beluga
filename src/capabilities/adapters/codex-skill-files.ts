import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { readSkillFile, skillFile, type SkillSource, staysIn } from '../../core/claude-code/skill-path.js';
import { isUnder } from '../../shared/path-inside.js';
import { type SkillSetup, codexSkillChars } from '../domain/setup.js';
import { headOf, installed, type SkillLimits } from './skill-files.js';

/**
 * Codex's skills from the folders it reads them from, for a Codex that can't list them itself:
 * yours (~/.codex/skills, ~/.agents/skills), the ones it comes with, each project's `.agents/skills`
 * up to its repository's root, your administrator's and your plugins'. Links are followed. Reads only.
 */
export interface CodexPlaces {
  /** ~/.codex. */
  readonly codexHome: string;
  /** Your home folder. */
  readonly userHome: string;
  readonly projects: ReadonlyArray<{ readonly name: string; readonly root: string }>;
  /** /etc/codex/skills. */
  readonly adminDir: string;
  /** The search's, which reads the skills for the agent. Unset: every link is followed, as Codex does. */
  readonly limits?: SkillLimits;
}

/** `inside`: the real folders that its links must not leave. Unset: yours, your administrator's, or no limit. */
type Source = Pick<SkillSetup, 'from' | 'where'> & { readonly dir: string; readonly inside?: readonly string[] };

/** Folders within a skills folder: Codex looks this deep. */
const DEPTH = 5;
const HEAD = 16_384;

/** Codex's own list; when it can't say it, what its folders hold. Never rejects. */
export async function codexSkills(list: (() => Promise<readonly SkillSetup[]>) | undefined, places: CodexPlaces): Promise<readonly SkillSetup[]> {
  const listed = await list?.().catch(() => undefined);
  if (!listed) return codexSkillsOnDisk(places);
  return places.limits ? keptIn(listed, places, places.limits) : listed;
}

/** Codex follows every link, and says only where each led: a project's or a plugin's skill is kept when its own folders lead there too. */
async function keptIn(listed: readonly SkillSetup[], places: CodexPlaces, limits: SkillLimits): Promise<SkillSetup[]> {
  if (!listed.some((s) => s.from === 'project' || s.from === 'plugin')) return [...listed];
  const config = await readFile(path.join(places.codexHome, 'config.toml'), 'utf8').catch(() => '');
  const sources = [...(await Promise.all(places.projects.map((p) => projectSources(p, limits)))).flat(), ...(await pluginSources(places.codexHome, config, true))];
  const found = new Map((await Promise.all(sources.map((s) => skillFiles(s)))).flat().map((f) => [f.file, f.source]));
  const all = [...sources.flatMap((s) => (s.inside ? [s.inside] : [])), await installed(path.join(places.codexHome, 'plugins'))];
  const kept = await Promise.all(
    listed.map(async (s): Promise<SkillSetup[]> => {
      if ((s.from !== 'project' && s.from !== 'plugin') || !s.file) return [s];
      const inside = all.find((roots) => roots.some((root) => isUnder(root, s.file!)));
      // In a folder of the project that Beluga doesn't look in itself: it led nowhere else.
      const source = found.get(s.file) ?? (inside === undefined ? undefined : { file: s.file, kind: 'skill' as const, from: { folder: path.dirname(path.dirname(s.file)), inside } });
      return source && (await skillFile(source)) === s.file ? [{ ...s, source }] : [];
    }),
  );
  return kept.flat();
}

export async function codexSkillsOnDisk(places: CodexPlaces): Promise<SkillSetup[]> {
  const config = await readFile(path.join(places.codexHome, 'config.toml'), 'utf8').catch(() => '');
  const off = await turnedOff(config);
  const sources: Source[] = [
    ...(await Promise.all(places.projects.map((p) => projectSources(p, places.limits)))).flat(),
    { dir: path.join(places.codexHome, 'skills'), from: 'user' },
    { dir: path.join(places.userHome, '.agents', 'skills'), from: 'user' },
    { dir: path.join(places.codexHome, 'skills', '.system'), from: 'system' },
    { dir: places.adminDir, from: 'admin' },
    ...(await pluginSources(places.codexHome, config, places.limits !== undefined)),
  ];
  const found = new Map<string, SkillSetup>();
  for (const source of sources) {
    for (const { file, source: own } of await skillFiles(source)) {
      if (found.has(file)) continue;
      const text = (await readSkillFile(own))?.text;
      if (text === undefined) continue;
      const head = headOf(text.slice(0, HEAD));
      const title = head.name || path.basename(path.dirname(file));
      const name = source.from === 'plugin' ? `${source.where}:${title}` : title;
      const isOff = off.files.has(file) || off.names.has(name);
      const st = await stat(file).catch(() => undefined);
      const added = st && (st.birthtimeMs || st.mtimeMs);
      found.set(file, { runtime: 'codex', name, from: source.from, ...(source.where ? { where: source.where } : {}), file, source: own, description: head.words.description, ...(isOff ? { off: true as const } : {}), chars: isOff ? 0 : codexSkillChars(name, head.description, file), ...(added ? { added } : {}) });
    }
  }
  return [...found.values()];
}

/** Every SKILL.md under a folder, links to folders followed, by its real path. A SKILL.md that is a link itself is none, as in Codex. */
async function skillFiles({ dir: folder, inside }: Pick<Source, 'dir' | 'inside'>, dir = folder, depth = DEPTH): Promise<Array<{ readonly file: string; readonly source: SkillSource }>> {
  const source: SkillSource = { file: path.join(dir, 'SKILL.md'), kind: 'skill', ...(inside === undefined ? {} : { from: { folder, inside } }) };
  const file = await skillFile(source);
  if (file) return [{ file, source }];
  // A folder of skills that leads out isn't looked into.
  if (inside !== undefined && !(await staysIn(inside, dir))) return [];
  if (!depth) return [];
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => !n.startsWith('.')).sort();
  const folders: string[] = [];
  for (const name of names) if ((await stat(path.join(dir, name)).catch(() => undefined))?.isDirectory()) folders.push(path.join(dir, name));
  return (await Promise.all(folders.map((f) => skillFiles({ dir: folder, ...(inside === undefined ? {} : { inside }) }, f, depth - 1)))).flat();
}

/** `.agents/skills` in a project's folder and each one above it, up to its repository's root; only its own outside a repository. */
async function projectSources(project: { readonly name: string; readonly root: string }, limits: SkillLimits | undefined): Promise<Source[]> {
  const inside = await limits?.(project.root);
  const dirs: string[] = [];
  for (let dir = path.resolve(project.root); ; dir = path.dirname(dir)) {
    dirs.push(dir);
    if (await stat(path.join(dir, '.git')).catch(() => undefined)) break;
    if (path.dirname(dir) === dir) {
      dirs.splice(1);
      break;
    }
  }
  return dirs.map((dir) => ({ dir: path.join(dir, '.agents', 'skills'), ...(inside ? { inside } : {}), from: 'project', where: dir === path.resolve(project.root) ? project.name : path.basename(dir) }));
}

/** Your installed plugins' skills: `plugins/cache/<marketplace>/<plugin>/<version>/skills`, for the ones turned on. */
async function pluginSources(codexHome: string, config: string, limited: boolean): Promise<Source[]> {
  const cache = path.join(codexHome, 'plugins', 'cache');
  const on = new Map(tables(config, /^\[plugins\.(?:"([^"]+)"|'([^']+)'|([\w@-]+))\]$/).map((t) => [t.name, !/^\s*enabled\s*=\s*false\b/m.test(t.body)]));
  const out: Source[] = [];
  for (const market of await readdir(cache).catch(() => [] as string[])) {
    for (const plugin of await readdir(path.join(cache, market)).catch(() => [] as string[])) {
      const dir = path.join(cache, market, plugin);
      const entries = await readdir(dir).catch(() => [] as string[]);
      // One installed for your account has no table in config.toml.
      if (!(on.get(`${plugin}@${market}`) ?? entries.includes('.codex-remote-plugin-install.json'))) continue;
      const version = entries.filter((n) => !n.startsWith('.')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
      if (version) out.push({ dir: path.join(dir, version, 'skills'), ...(limited ? { inside: await installed(path.join(dir, version)) } : {}), from: 'plugin', where: plugin });
    }
  }
  return out;
}

/** The skills `[[skills.config]]` turns off, by file or by name. */
async function turnedOff(config: string): Promise<{ readonly files: ReadonlySet<string>; readonly names: ReadonlySet<string> }> {
  const files = new Set<string>();
  const names = new Set<string>();
  for (const { body } of tables(config, /^\[\[skills\.config\]\]$/)) {
    if (!/^\s*enabled\s*=\s*false\b/m.test(body)) continue;
    const value = (key: string): string | undefined => {
      const m = new RegExp(`^\\s*${key}\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)')`, 'm').exec(body);
      return m ? (m[2] ?? m[1]!.replace(/\\(.)/g, '$1')) : undefined;
    };
    const file = value('path');
    const name = value('name');
    // The file itself, or its folder.
    if (file) for (const p of [file, path.join(file, 'SKILL.md')]) files.add(await realpath(p).catch(() => p));
    if (name) names.add(name);
  }
  return { files, names };
}

/** A TOML file's tables whose header matches, with their lines. */
function tables(config: string, header: RegExp): Array<{ readonly name: string; readonly body: string }> {
  const out: Array<{ name: string; body: string }> = [];
  let into: { name: string; body: string } | undefined;
  for (const line of config.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      const m = header.exec(line.replace(/#.*$/, '').trim());
      into = m ? { name: m[1] ?? m[2] ?? m[3] ?? '', body: '' } : undefined;
      if (into) out.push(into);
    } else if (into) into.body += `${line}\n`;
  }
  return out;
}
