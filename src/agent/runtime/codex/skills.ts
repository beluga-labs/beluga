import { readFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { skillText } from '../../../capabilities/domain/skill-text.js';
import { codexHome } from '../../../core/claude-code/launch.js';
import { fillArguments, findSkill } from '../../../core/claude-code/skills.js';
import { CLAUDE_BUILT_INS, notOnCodex } from '../../../shared/skills.js';

export { fillArguments };

/**
 * Claude Code's skills and custom commands on Codex (BLG-456). A message starting `/name` means
 * one of them on Claude, which expands it itself; Codex doesn't know them, so Beluga maps what maps:
 * - a skill (skills/<name>/SKILL.md) goes in as Codex's own skill input when Codex has it too (it reads the file), else as its text;
 * - a custom command (commands/<name>.md) becomes the prompt, $ARGUMENTS filled in;
 * - what has no Codex equivalent (Claude Code's built-in commands, a skill's allowed-tools, model,
 *   forked context, agent or hooks) is said in a "not on Codex" note, never dropped silently.
 * Capability `skills: 'mapped'` tells the screens so.
 */

export interface MappedPrompt {
  /** The message as Codex gets it. */
  readonly prompt: string;
  /** A skill to give Codex with it (UserInput `skill`). */
  readonly skill?: { readonly name: string; readonly path: string };
  /** A skill whose text is in the prompt. */
  readonly read?: { readonly name: string; readonly path: string };
  /** What didn't map, in words, for the chat. */
  readonly notes: readonly string[];
}

/** `own`: only for a run with Beluga's search (its list of skills may be left out), where Codex drops a skill whose file it doesn't list. */
export async function mapSlash(prompt: string, cwd: string, home: string, own?: CodexFolders): Promise<MappedPrompt> {
  // "//name": the / menu's way of saying a skill that shares a Beluga command's name.
  const m = /^\/\/?([\w.:-]+)(?:\s+([\s\S]*))?$/.exec(prompt.trim());
  if (!m) return { prompt, notes: [] };
  const name = m[1]!;
  const args = (m[2] ?? '').trim();
  const ask = args ? `Use the ${name} skill: ${args}` : `Use the ${name} skill.`;
  const found = await findSkill(name, cwd, home);
  // Codex's own skill: it knows the file, also when its list of skills is left out of the run.
  const codexs = !own || found?.kind === 'command' ? undefined : await ownSkill(name, cwd, own);
  if (codexs && (!found || (await real(found.file)) === codexs)) return { prompt: ask, skill: { name, path: codexs }, notes: found ? notesOn(name, found.fields) : [] };
  if (!found) {
    if (CLAUDE_BUILT_INS.has(name)) return { prompt, notes: [`/${name} is one of Claude Code's own commands: not on Codex, so it went in as plain text.`] };
    return { prompt, notes: [] };
  }
  const notes = notesOn(name, found.fields);
  if (found.kind === 'command') return { prompt: fillArguments(found.body, args, found.source === 'plugin' ? found.dir : undefined), notes };
  if (!own) return { prompt: ask, skill: { name, path: found.file }, notes };
  // Codex drops a skill whose file it doesn't know, without a word: one that only Claude Code has goes in as its text.
  const file = await real(found.file);
  const { text, folder } = skillText(await readFile(file, 'utf8'), file, args);
  return { prompt: `${ask}\n\nIts folder: ${folder}\nIts instructions:\n\n${text}`, read: { name, path: file }, notes };
}

/** Where Codex keeps skills of its own. */
export interface CodexFolders {
  readonly codexHome: string;
  readonly userHome: string;
}

export const codexFolders = (): CodexFolders => ({ codexHome: codexHome(), userHome: os.homedir() });

/** The real path of a skill in one of Codex's folders, which is how Codex knows it. */
async function ownSkill(name: string, cwd: string, { codexHome, userHome }: CodexFolders): Promise<string | undefined> {
  if (name.includes(':') || name.includes('..')) return undefined;
  for (const dir of [path.join(cwd, '.agents', 'skills'), path.join(codexHome, 'skills'), path.join(userHome, '.agents', 'skills'), path.join(codexHome, 'skills', '.system')]) {
    const file = await realpath(path.join(dir, name, 'SKILL.md')).catch(() => undefined);
    if (file) return file;
  }
  return undefined;
}

const real = (file: string): Promise<string> => realpath(file).catch(() => file);

function notesOn(name: string, fields: Readonly<Record<string, string>>): string[] {
  const unmapped = notOnCodex(fields);
  return unmapped.length ? [`/${name} runs on Codex without ${unmapped.join(', ')} (not on Codex).`] : [];
}
