import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { plugins } from '../../core/claude-code/skills.js';
import type { SkillSetup } from '../domain/setup.js';

/**
 * Claude Code's skills and custom commands on this computer (yours, your projects', your plugins'),
 * with what it gets about each. Codex's: codex-skill-files.ts.
 */

/** Claude Code cuts longer descriptions. */
const DESCRIPTION_MAX = 1_536;
const HEAD = 16_384;

export async function claudeSkills(home: string, projects: ReadonlyArray<{ readonly name: string; readonly root: string }>): Promise<SkillSetup[]> {
  const found = await Promise.all([
    ...projects.map((p) => skillsIn(path.join(p.root, '.claude'), { runtime: 'claude', from: 'project', where: p.name })),
    skillsIn(home, { runtime: 'claude', from: 'user' }),
    ...(await plugins(home)).map((p) => skillsIn(p.dir, { runtime: 'claude', from: 'plugin', where: p.name }, `${p.name}:`)),
  ]);
  return found.flat();
}

type Place = Pick<SkillSetup, 'runtime' | 'from' | 'where'>;

async function skillsIn(dir: string, place: Place, prefix = ''): Promise<SkillSetup[]> {
  const skills = (await names(path.join(dir, 'skills'))).map((n) => ({ name: n, file: path.join(dir, 'skills', n, 'SKILL.md') }));
  const commands = (await names(path.join(dir, 'commands'))).filter((n) => n.endsWith('.md')).map((n) => ({ name: n.slice(0, -'.md'.length), file: path.join(dir, 'commands', n) }));
  const read = await Promise.all(
    [...skills, ...commands].map(async ({ name, file }): Promise<SkillSetup[]> => {
      const text = await readFile(file, 'utf8').catch(() => undefined);
      if (text === undefined) return [];
      const head = headOf(text.slice(0, HEAD));
      const st = await stat(file).catch(() => undefined);
      // Claude Code lists a skill by its folder, with the name it gives itself beside it, and takes either.
      const also = head.name && head.name !== name ? `${prefix}${head.name}` : undefined;
      const shown = `${prefix}${name}`;
      const line = `- ${shown}${also ? ` (${head.name})` : ''}: \n`;
      // `birthtime` is 0 where the disk doesn't keep it.
      const added = st && (st.birthtimeMs || st.mtimeMs);
      return [{ ...place, name: shown, ...(also ? { also } : {}), file, description: [head.words.description, head.words.whenToUse].filter(Boolean).join(' '), ...(head.hidden || head.hooks ? { manual: true as const } : {}), chars: head.hidden ? 0 : line.length + Math.min(DESCRIPTION_MAX, head.description + (head.whenToUse && head.whenToUse + 1)), ...(added ? { added } : {}) }];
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
