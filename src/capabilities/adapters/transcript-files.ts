import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { readsZstd } from './line-file.js';

/** The files your past Claude and Codex conversations are in. */
export interface TranscriptFile {
  readonly runtime: 'claude' | 'codex';
  readonly file: string;
  /** Its name without `.zst`: compressing a file doesn't make it another one. */
  readonly name: string;
  /** Claude: the conversation whose sub-agent's file this is, by its name. */
  readonly parent?: string;
}

export async function transcriptFiles(claudeHome: string, codexHome: string): Promise<TranscriptFile[]> {
  const claude = (await filesUnder(path.join(claudeHome, 'projects'))).filter((f) => f.endsWith('.jsonl')).map((file): TranscriptFile => ({ runtime: 'claude', file, name: file, ...parentIn(file) }));
  const rollouts = (await Promise.all(['sessions', 'archived_sessions'].map((d) => filesUnder(path.join(codexHome, d))))).flat().filter((f) => /^rollout-.*\.jsonl(\.zst)?$/.test(path.basename(f)));
  const plain = new Set(rollouts.filter((f) => f.endsWith('.jsonl')));
  const codex = rollouts
    .filter((f) => plain.has(f) || (readsZstd && !plain.has(f.slice(0, -'.zst'.length))))
    .map((file): TranscriptFile => ({ runtime: 'codex', file, name: file.replace(/\.zst$/, '') }));
  // A conversation before its sub-agents: it says whose they are. Codex names its files by their time.
  return [...claude.filter((f) => !f.parent), ...claude.filter((f) => f.parent), ...codex.sort((a, b) => (path.basename(a.name) < path.basename(b.name) ? -1 : 1))];
}

/** `<conversation>/subagents/…` sits beside `<conversation>.jsonl`. */
function parentIn(file: string): { parent?: string } {
  const at = file.indexOf(`${path.sep}subagents${path.sep}`);
  return at < 0 ? {} : { parent: `${file.slice(0, at)}.jsonl` };
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesUnder(p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}
