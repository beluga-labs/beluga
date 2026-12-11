import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isSecretPath } from '../../core/shares.js';
import { isUnder } from '../../shared/path-inside.js';

/**
 * The file a skill really is, or undefined when Beluga must not read it: a skill comes with a project
 * or a plugin, and Beluga reads it outside every agent's own limits. Its folder may be a link
 * (~/.claude/skills/x → ~/.agents/skills/x). The file may not lead out of that folder, nor to a secret.
 */
export async function skillFile(file: string): Promise<string | undefined> {
  const [real, folder] = await Promise.all([realpath(file), realpath(path.dirname(file))]).catch(() => []);
  if (!real || !folder || !isUnder(folder, real) || isSecretPath(real)) return undefined;
  // Codex lists a skill by where its link leads: there it must still be one.
  const isCommand = path.basename(path.dirname(file)) === 'commands';
  return isCommand ? (real.endsWith('.md') ? real : undefined) : path.basename(real) === 'SKILL.md' ? real : undefined;
}

/** Its text. Undefined: it can't be read, or must not be. */
export async function readSkillFile(file: string): Promise<{ readonly file: string; readonly text: string } | undefined> {
  const real = await skillFile(file);
  if (!real) return undefined;
  // Swapped for a link since: not followed.
  const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined);
  try {
    return handle && { file: real, text: await handle.readFile('utf8') };
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}
