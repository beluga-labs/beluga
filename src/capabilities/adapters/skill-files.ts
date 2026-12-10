import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { plugins } from '../../core/claude-code/skills.js';
import type { SkillSetup } from '../domain/setup.js';

/**
 * The skills and custom commands on this computer, with what each agent gets about them: Claude
 * Code's (yours, your projects', your plugins') and Codex's (~/.codex/skills). Only its name, the
 * length of its description and when its file came here are kept.
 */

/** Longer descriptions are cut: Claude Code's limit, then Codex's. */
const CLAUDE_MAX = 1_536;
const CODEX_MAX = 1_024;
const HEAD = 16_384;

export async function claudeSkills(home: string, projects: ReadonlyArray<{ readonly name: string; readonly root: string }>): Promise<SkillSetup[]> {
  const found = await Promise.all([
    ...projects.map((p) => skillsIn(path.join(p.root, '.claude'), { runtime: 'claude', from: 'project', where: p.name })),
    skillsIn(home, { runtime: 'claude', from: 'user' }),
    ...(await plugins(home)).map((p) => skillsIn(p.dir, { runtime: 'claude', from: 'plugin', where: p.name }, `${p.name}:`)),
  ]);
  return found.flat();
}

export async function codexSkills(home: string): Promise<SkillSetup[]> {
  // Codex lists a skill with its file's path, and knows no custom commands.
  return skillsIn(home, { runtime: 'codex', from: 'user' }, '', CODEX_MAX, true);
}

type Place = Pick<SkillSetup, 'runtime' | 'from' | 'where'>;

async function skillsIn(dir: string, place: Place, prefix = '', max = CLAUDE_MAX, codex = false): Promise<SkillSetup[]> {
  const skills = (await names(path.join(dir, 'skills'))).map((n) => ({ name: n, file: path.join(dir, 'skills', n, 'SKILL.md') }));
  const commands = codex ? [] : (await names(path.join(dir, 'commands'))).filter((n) => n.endsWith('.md')).map((n) => ({ name: n.slice(0, -'.md'.length), file: path.join(dir, 'commands', n) }));
  const read = await Promise.all(
    [...skills, ...commands].map(async ({ name, file }): Promise<SkillSetup[]> => {
      const text = await readFile(file, 'utf8').catch(() => undefined);
      if (text === undefined) return [];
      const head = headOf(text.slice(0, HEAD));
      const st = await stat(file).catch(() => undefined);
      const shown = `${prefix}${head.name || name}`;
      const line = `- ${shown}: \n${codex ? `(file: ${file})` : ''}`;
      // `birthtime` is 0 where the disk doesn't keep it.
      const added = st && (st.birthtimeMs || st.mtimeMs);
      return [{ ...place, name: shown, chars: head.hidden ? 0 : line.length + Math.min(max, head.description), ...(added ? { added } : {}) }];
    }),
  );
  return read.flat();
}

const names = async (dir: string): Promise<string[]> => (await readdir(dir).catch(() => [] as string[])).filter((n) => !n.startsWith('.'));

/** A skill's name, how long its description is (one line, or a block of them), and whether only you can start it. */
export function headOf(text: string): { readonly name?: string; readonly description: number; readonly hidden: boolean } {
  const lines = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]?.split(/\r?\n/) ?? [];
  const field = (key: string): string => {
    const i = lines.findIndex((l) => l.startsWith(`${key}:`));
    if (i < 0) return '';
    const first = lines[i]!.slice(key.length + 1).trim();
    const end = lines.slice(i + 1).findIndex((l) => l.trim() && !/^\s/.test(l));
    const more = lines.slice(i + 1, end < 0 ? undefined : i + 1 + end).map((l) => l.trim());
    return [/^[|>][+-]?\d*$/.test(first) ? '' : first.replace(/^(['"])(.*)\1$/, '$2'), ...more].filter(Boolean).join(' ');
  };
  const name = field('name');
  return { ...(name ? { name } : {}), description: [field('description'), field('when_to_use')].filter(Boolean).join(' ').length, hidden: field('disable-model-invocation') === 'true' };
}
