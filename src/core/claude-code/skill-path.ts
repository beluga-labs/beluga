import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isUnder } from '../../shared/path-inside.js';
import { isSecretPath } from '../shares.js';

/** A skill's SKILL.md or a command's .md as it is set up, its links not followed. */
export interface SkillSource {
  readonly file: string;
  readonly kind: 'skill' | 'command';
  /** The search's limit. Unset: your own folders, whose links only you can change. */
  readonly from?: SkillHome;
}

/** A place that others may write to: its skills must stay in it. */
export interface SkillHome {
  /** Its folder of skills or commands. */
  readonly folder: string;
  /** The real folders it may lead to: the project's repository, a worktree's main folder, or the plugin's install folder. */
  readonly inside: readonly string[];
}

/**
 * For the search alone. Your agents' own programs, the / menu and a typed /name find skills their own way.
 *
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

/** Whether these, links followed, are in one of those real folders. */
export async function staysIn(inside: readonly string[], ...paths: readonly string[]): Promise<boolean> {
  const reals = await Promise.all(paths.map(realOf));
  return reals.every((p) => p !== undefined && inside.some((root) => isUnder(root, p)));
}

/**
 * The real top folder of the repository this folder is in; the folder itself outside one. Found by
 * going up from it, and what a `.git` says is never read, as whoever writes to the project may have
 * written it: one more only makes this smaller. With one taken away, `known` (the project's or the
 * worktree's folder in Beluga's own record) is as far as it goes, and it never holds your home folder.
 */
export async function repoOf(folder: string, known?: string, home = os.homedir()): Promise<string | undefined> {
  const [start, end, yours] = await Promise.all([realOf(folder), known === undefined ? undefined : realOf(known), realOf(home)]);
  if (!start) return undefined;
  // A link that led out of the record's folder brings no other repository.
  if (end && !isUnder(end, start)) return end;
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (dir !== start && yours && isUnder(dir, yours)) return start;
    if (dir === end || (await lstat(path.join(dir, '.git')).catch(() => undefined))) return dir;
    if (path.dirname(dir) === dir) return start;
  }
}

const realOf = (p: string): Promise<string | undefined> => realpath(p).catch(() => undefined);
