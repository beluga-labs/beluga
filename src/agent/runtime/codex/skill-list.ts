import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { codexSkillChars } from '../../../capabilities/domain/setup.js';
import type { SkillSetup } from '../../../capabilities/domain/setup.js';
import { isUnder } from '../../../shared/path-inside.js';
import type { CodexConnection } from './app-server.js';

/**
 * The skills your Codex has, as its own app-server says (`skills/list`, shapes from codex-cli
 * 0.175): yours, your projects', the ones it comes with, your administrator's and your plugins'.
 * Only asked: turning one off is yours to write (config.toml), never Beluga's.
 */

/** How long Codex gets, starting included: past it the folders are read instead. */
const LIST_MS = 15_000;

interface CodexSkill {
  readonly name: string;
  readonly description?: string;
  /** Its SKILL.md, links followed. */
  readonly path: string;
  readonly scope: 'user' | 'repo' | 'system' | 'admin';
  readonly enabled: boolean;
  readonly pluginId?: string | null;
}

/** Rejects when Codex is too old, fails or takes too long. */
export async function listCodexSkills(connect: () => Promise<CodexConnection>, projects: readonly string[], ms = LIST_MS): Promise<SkillSetup[]> {
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const opening = connect();
  // Up only after the wait was over: closed at once.
  void opening.then((conn) => (late ? conn.proc.kill() : undefined)).catch(() => undefined);
  const asked = opening.then(async (conn) => {
    try {
      return await conn.rpc.request<{ readonly data?: ReadonlyArray<{ readonly cwd: string; readonly skills?: readonly CodexSkill[] }> }>('skills/list', { cwds: [...projects] }, ms);
    } finally {
      await conn.proc.kill();
    }
  });
  const answer = await Promise.race([asked, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Codex took too long to list its skills')), ms)))])
    .catch((err: unknown) => {
      late = true;
      throw err;
    })
    .finally(() => clearTimeout(timer));
  if (!answer.data?.length) throw new Error('Codex listed no folder');
  const roots = await Promise.all(projects.map(async (p) => ({ name: path.basename(p), root: await realpath(p).catch(() => p) })));
  // Every folder lists your own skills again: one file is one skill.
  const found = new Map<string, CodexSkill>();
  for (const entry of answer.data) for (const s of entry.skills ?? []) if (!found.has(s.path)) found.set(s.path, s);
  return Promise.all([...found.values()].map((s) => setupOf(s, roots)));
}

const FROM = { user: 'user', repo: 'project', system: 'system', admin: 'admin' } as const;

async function setupOf(s: CodexSkill, roots: ReadonlyArray<{ readonly name: string; readonly root: string }>): Promise<SkillSetup> {
  const plugin = s.pluginId?.split('@')[0];
  const from = plugin ? 'plugin' : FROM[s.scope];
  // A skill of the repository above a project's folder is named by its own repository.
  const where = plugin ?? (from === 'project' ? (roots.find((r) => isUnder(r.root, s.path))?.name ?? repoNameOf(s.path)) : undefined);
  const st = await stat(s.path).catch(() => undefined);
  const added = st && (st.birthtimeMs || st.mtimeMs);
  return { runtime: 'codex', name: s.name, from, ...(where ? { where } : {}), file: s.path, ...(s.description ? { description: s.description } : {}), ...(s.enabled ? {} : { off: true as const }), chars: s.enabled ? codexSkillChars(s.name, s.description?.length ?? 0, s.path) : 0, ...(added ? { added } : {}) };
}

/** `/work/app/.agents/skills/x/SKILL.md` → `app`. */
function repoNameOf(file: string): string | undefined {
  const at = file.search(/[\\/]\.(?:agents|codex)[\\/]skills[\\/]/);
  return at > 0 ? path.basename(file.slice(0, at)) : undefined;
}
