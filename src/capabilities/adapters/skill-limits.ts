import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { repoOf, skillFile, staysIn } from '../../core/claude-code/skill-path.js';
import { plugins } from '../../core/claude-code/skills.js';
import { isUnder } from '../../shared/path-inside.js';
import { installed, type SkillLimits } from './skill-files.js';

/** How far the links of a project's skills may lead in the search, and what that leaves out. Reads only. */

/** What Beluga's own record says of a project. */
export interface KnownProject {
  readonly root: string;
  readonly workspaces: ReadonlyArray<{ readonly path: string }>;
}

/**
 * The repository the skills are in and, for a worktree, the project's main folder (`folder`). Which
 * folder that is comes from Beluga's record, never from a file in the project (repoOf).
 */
export function skillLimits(projects: () => readonly KnownProject[], folder: string | undefined): SkillLimits {
  return async (root) => {
    const known = projects()
      .flatMap((p) => [p.root, ...p.workspaces.map((w) => w.path)])
      .filter((p) => isUnder(p, root))
      .sort((a, b) => b.length - a.length)[0];
    const found = await Promise.all([repoOf(root, known), folder === undefined ? undefined : repoOf(folder, folder)]);
    return [...new Set(found.filter((f) => f !== undefined))];
  };
}

/** Codex looks this deep. */
const DEPTH = 5;

/** The folders and files the search leaves out, as a link there leads too far, in words. */
export async function leftOut(home: string, project: { readonly name: string; readonly root: string } | undefined, limits: SkillLimits): Promise<string[]> {
  const inside = project && path.resolve(project.root, '.claude') !== path.resolve(home) ? await limits(project.root) : undefined;
  const found = await Promise.all([
    ...(project && inside ? ['.claude/skills', '.claude/commands', '.agents/skills'].map(async (folder) => (await leading(project.root, folder, inside)).map((f) => `${f} in ${project.name}: a link there leads out of the project’s repository`)) : []),
    ...(await plugins(home)).map(async (p) => {
      const own = await installed(p.dir);
      return (await Promise.all(['skills', 'commands'].map((folder) => leading(p.dir, folder, own)))).flat().map((f) => `${f} of the plugin ${p.name}: a link there leads out of the plugin’s folder`);
    }),
  ]);
  return found.flat();
}

/** What in this folder leads out, by its path from `root`. One skill's own folder may. */
async function leading(root: string, folder: string, inside: readonly string[], depth = DEPTH): Promise<string[]> {
  const dir = path.join(root, folder);
  // None there, or a link to nothing.
  if (!(await realpath(dir).catch(() => undefined))) return [];
  if (!(await staysIn(inside, dir))) return [folder];
  if (!depth || folder.endsWith('.claude/skills') || folder === 'skills') return [];
  const entries = await readdir(dir).catch(() => [] as string[]);
  const deeper = entries.filter((n) => !n.startsWith('.')).map(async (n) => (folder.startsWith('.agents/') && (await skillFile({ file: path.join(dir, n, 'SKILL.md'), kind: 'skill' })) ? [] : leading(root, path.posix.join(folder, n), inside, depth - 1)));
  return (await Promise.all(deeper)).flat().sort();
}
