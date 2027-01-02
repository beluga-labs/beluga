import { promises as fs, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AGENT_ABOUT_FILE, AGENT_SCRATCH_DIR, agentOfScratchPath } from '../shared/scratch-dir.js';
import { underPart } from '../shared/path-inside.js';

/**
 * Sub-agents' own scratch folders (`.beluga/scratch/agents/<name>/`): which worktree one goes in, and
 * what each agent was asked to do, kept in the folder itself so the Scratch tab can still name it once
 * the agent is done, after a restart, or on another computer.
 */

const MAX_TITLE = 120;
const MAX_ABOUT_BYTES = 4096;

/**
 * The worktree a sub-agent works in: a chat can work in several, and its session stays in the first
 * one's folder while its shell is in another. Of `roots`, the deepest one `at` is in; else `home`.
 */
export function agentScratchRoot(home: string, roots: readonly string[], at: string): string {
  const inside = [home, ...roots].filter((r) => r === at || underPart(r, at) !== undefined);
  return inside.sort((a, b) => b.length - a.length)[0] ?? home;
}

/** Makes a sub-agent's folder, with its title in it. Never throws: the agent can make the folder itself. */
export function makeAgentScratch(dir: string, title: string | undefined): void {
  try {
    mkdirSync(dir, { recursive: true });
    if (title?.trim()) writeFileSync(path.join(dir, AGENT_ABOUT_FILE), `${JSON.stringify({ title: title.trim().slice(0, MAX_TITLE) })}\n`);
  } catch {
    // No folder or no title: the tab then names it by its folder.
  }
}

/** A title never changes, so each is read once. */
const known = new Map<string, string>();

async function titleIn(dir: string): Promise<string | undefined> {
  const file = path.join(dir, AGENT_ABOUT_FILE);
  const had = known.get(file);
  if (had !== undefined) return had;
  try {
    const st = await fs.lstat(file);
    if (!st.isFile() || st.size > MAX_ABOUT_BYTES) return undefined;
    const title = (JSON.parse(await fs.readFile(file, 'utf8')) as { title?: unknown } | null)?.title;
    if (typeof title !== 'string' || !title.trim()) return undefined;
    const short = title.trim().slice(0, MAX_TITLE);
    known.set(file, short);
    return short;
  } catch {
    return undefined; // made before folders had one, or not readable
  }
}

/** The titles of the sub-agents whose folders these files are in, by folder name (undefined: none has one). */
export async function agentTitles(root: string, files: ReadonlyArray<{ readonly path: string }>): Promise<Readonly<Record<string, string>> | undefined> {
  const names = [...new Set(files.flatMap((f) => agentOfScratchPath(f.path) ?? []))];
  const titles = await Promise.all(names.map(async (name) => [name, await titleIn(path.join(root, AGENT_SCRATCH_DIR, name))] as const));
  const found = titles.filter((t): t is readonly [string, string] => t[1] !== undefined);
  return found.length ? Object.fromEntries(found) : undefined;
}
