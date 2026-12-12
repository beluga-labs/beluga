import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { readSkillFile, type SkillSource, staysIn } from '../../core/claude-code/skill-path.js';
import { plugins } from '../../core/claude-code/skills.js';
import type { SkillSetup } from '../domain/setup.js';

/**
 * Claude Code's skills and custom commands on this computer (yours, your projects', your plugins'),
 * with what it gets about each. Codex's: codex-skill-files.ts.
 */

/** Claude Code cuts longer descriptions. */
const DESCRIPTION_MAX = 1_536;
const HEAD = 16_384;

/** The real folders that the links of a project in this folder may lead to. */
export type SkillLimits = (root: string) => Promise<readonly string[]>;

/** `limits`: the search's, which reads the skills for the agent. Without them every link is followed, as Claude Code does. */
export async function claudeSkills(home: string, projects: ReadonlyArray<{ readonly name: string; readonly root: string }>, limits?: SkillLimits): Promise<SkillSetup[]> {
  const found = await Promise.all([
    // In ~ the project's .claude is your own folder.
    ...projects.map(async (p) => skillsIn(path.join(p.root, '.claude'), { runtime: 'claude', from: 'project', where: p.name }, '', path.resolve(p.root, '.claude') === path.resolve(home) ? undefined : await limits?.(p.root))),
    skillsIn(home, { runtime: 'claude', from: 'user' }),
    ...(await plugins(home)).map(async (p) => skillsIn(p.dir, { runtime: 'claude', from: 'plugin', where: p.name }, `${p.name}:`, limits && (await installed(p.dir)))),
  ]);
  return found.flat();
}

type Place = Pick<SkillSetup, 'runtime' | 'from' | 'where'>;

/** The folder where a plugin really is. */
export const installed = async (dir: string): Promise<readonly string[]> => [await realpath(dir).catch(() => dir)];

/** `inside`: the real folders that its links must not leave. Unset: your own, or no limit. */
async function skillsIn(dir: string, place: Place, prefix = '', inside?: readonly string[]): Promise<SkillSetup[]> {
  const entries = async (kind: SkillSource['kind']): Promise<Array<{ name: string; source: SkillSource }>> => {
    const folder = path.join(dir, `${kind}s`);
    if (inside !== undefined && !(await staysIn(inside, folder))) return [];
    const from = inside === undefined ? {} : { from: { folder, inside } };
    const found = await names(folder);
    return kind === 'skill' ? found.map((n) => ({ name: n, source: { file: path.join(folder, n, 'SKILL.md'), kind, ...from } })) : found.filter((n) => n.endsWith('.md')).map((n) => ({ name: n.slice(0, -'.md'.length), source: { file: path.join(folder, n), kind, ...from } }));
  };
  const read = await Promise.all(
    [...(await entries('skill')), ...(await entries('command'))].map(async ({ name, source }): Promise<SkillSetup[]> => {
      const { file } = source;
      const text = (await readSkillFile(source))?.text;
      if (text === undefined) return [];
      const head = headOf(text.slice(0, HEAD));
      const st = await stat(file).catch(() => undefined);
      // Claude Code lists a skill by its folder, with the name it gives itself beside it, and takes either.
      const also = head.name && head.name !== name ? `${prefix}${head.name}` : undefined;
      const shown = `${prefix}${name}`;
      const line = `- ${shown}${also ? ` (${head.name})` : ''}: \n`;
      // `birthtime` is 0 where the disk doesn't keep it.
      const added = st && (st.birthtimeMs || st.mtimeMs);
      return [{ ...place, name: shown, ...(also ? { also } : {}), file, source, description: [head.words.description, head.words.whenToUse].filter(Boolean).join(' '), ...(head.hidden || head.hooks ? { manual: true as const } : {}), chars: head.hidden ? 0 : line.length + Math.min(DESCRIPTION_MAX, head.description + (head.whenToUse && head.whenToUse + 1)), ...(added ? { added } : {}) }];
    }),
  );
  return read.flat();
}

const names = async (dir: string): Promise<string[]> => (await readdir(dir).catch(() => [] as string[])).filter((n) => !n.startsWith('.'));

/** A skill's name, how long its description is (one line, or a block of them) and what Claude Code adds to it (`when_to_use`), whether only you can start it, and whether it brings hooks. */
export function headOf(text: string): { readonly name?: string; readonly description: number; readonly whenToUse: number; readonly hidden: boolean; readonly hooks: boolean; readonly words: { readonly description: string; readonly whenToUse: string } } {
  const lines = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]?.split(/\r?\n/) ?? [];
  const field = (key: string): string => {
    const i = lines.findIndex((l) => l.startsWith(`${key}:`));
    if (i < 0) return '';
    const first = lines[i]!.slice(key.length + 1).trim();
    const end = lines.slice(i + 1).findIndex((l) => l.trim() && !/^\s/.test(l));
    const more = lines.slice(i + 1, end < 0 ? undefined : i + 1 + end).map((l) => l.trim());
    if (/^[|>][+-]?\d*$/.test(first)) return more.filter(Boolean).join(' ');
    if (/^['"]/.test(first)) return [first, ...more].filter(Boolean).join(' ').replace(/^(['"])(.*)\1$/, '$2');
    // YAML: without quotes, a ` #` starts a comment, so its agent never gets the rest.
    return [first, ...more].filter(Boolean).join(' ').replace(/(?:^|\s)#.*$/, '');
  };
  const name = field('name');
  const words = { description: field('description'), whenToUse: field('when_to_use') };
  return { ...(name ? { name } : {}), description: words.description.length, whenToUse: words.whenToUse.length, hidden: field('disable-model-invocation') === 'true', hooks: lines.some((l) => l.startsWith('hooks:')), words };
}
