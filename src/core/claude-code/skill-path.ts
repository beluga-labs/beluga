import { constants } from 'node:fs';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isUnder } from '../../shared/path-inside.js';
import { isSecretPath } from '../shares.js';

/** A skill's SKILL.md or a command's .md as it is set up, its links not followed. */
export interface SkillSource {
  readonly file: string;
  readonly kind: 'skill' | 'command';
  /** Unset: your own folders, whose links only you can change. */
  readonly from?: SkillHome;
}

/** A place that others may write to: its skills must stay in it. */
export interface SkillHome {
  /** Its folder of skills or commands. */
  readonly folder: string;
  /** The project, or the plugin's install folder. */
  readonly inside: string;
}

/**
 * The file a skill really is, or undefined when Beluga must not read it: a skill comes with a project
 * or a plugin, and Beluga reads it outside every agent's own limits. A SKILL.md never leads out of its
 * own folder, and nothing leads to a secret. That folder may itself be a link (skills/x →
 * ~/.agents/skills/x), as it gives one SKILL.md. Any link above it, and each one to a command, gives
 * whatever files are there: in a project or a plugin it has to stay inside.
 */
export async function skillFile({ file, kind, from }: SkillSource): Promise<string | undefined> {
  const real = await realOf(file);
  const folder = await realOf(path.dirname(file));
  if (!real || !folder || !isUnder(folder, real) || isSecretPath(real)) return undefined;
  // Codex lists a skill by where its link leads: there it must still be one.
  if (kind === 'command' ? !real.endsWith('.md') : path.basename(real) !== 'SKILL.md') return undefined;
  if (from && !(await staysIn(from.inside, from.folder, kind === 'command' ? file : path.dirname(path.dirname(file))))) return undefined;
  return real;
}

/** Its text. Undefined: it can't be read, or must not be. Looked at again each time, as a link can change. */
export async function readSkillFile(source: SkillSource): Promise<{ readonly file: string; readonly text: string } | undefined> {
  const real = await skillFile(source);
  if (!real) return undefined;
  // Swapped for a link since: not followed.
  const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined);
  if (!handle) return undefined;
  try {
    // Nor a folder above it, swapped between the look and the opening.
    const [opened, there, again] = await Promise.all([handle.stat(), stat(real), realOf(real)]);
    if (again !== real || opened.ino !== there.ino || opened.dev !== there.dev) return undefined;
    return { file: real, text: await handle.readFile('utf8') };
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/** Whether these, links followed, are in that project or plugin. A worktree's main checkout is the same project. */
export async function staysIn(inside: string, ...paths: readonly string[]): Promise<boolean> {
  const root = await realOf(inside);
  if (!root) return false;
  const main = await mainCheckoutOf(root);
  const reals = await Promise.all(paths.map(realOf));
  return reals.every((p) => p !== undefined && (isUnder(root, p) || (main !== undefined && isUnder(main, p))));
}

/**
 * The main checkout of the worktree this real folder is in. Its `.git` file only says so, and a friend
 * may write it: the main checkout must name this worktree too, where they can't write.
 */
async function mainCheckoutOf(root: string): Promise<string | undefined> {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    const st = await stat(dotGit).catch(() => undefined);
    if (!st && path.dirname(dir) !== dir) continue;
    if (!st?.isFile()) return undefined;
    const said = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8').catch(() => ''))?.[1]?.trim();
    const gitDir = said && (await realOf(path.resolve(dir, said)));
    if (!gitDir) return undefined;
    const worktrees = path.dirname(gitDir);
    if (path.basename(worktrees) !== 'worktrees' || path.basename(path.dirname(worktrees)) !== '.git') return undefined;
    const back = (await readFile(path.join(gitDir, 'gitdir'), 'utf8').catch(() => '')).trim();
    return back && (await realOf(path.resolve(gitDir, back))) === (await realOf(dotGit)) ? path.dirname(path.dirname(worktrees)) : undefined;
  }
}

const realOf = (p: string): Promise<string | undefined> => realpath(p).catch(() => undefined);
