import type { SkillSetup } from './setup.js';

/**
 * The skills known here, by their SKILL.md: which one Codex opened. The same skill can be read
 * from elsewhere than it's listed: through a link, in a worktree of its project, or in an earlier
 * version of its plugin. In memory only.
 */
export interface SkillBookDeps {
  /** A file's real path, links followed; undefined when it's gone. */
  readonly realOf: (file: string) => string | undefined;
  /** The folder of the project a folder is in, a worktree's too. */
  readonly projectOf: (dir: string) => string | undefined;
  /** Read the skills here again. */
  readonly scan: () => Promise<readonly SkillSetup[]>;
}

export class SkillBook {
  private names = new Map<string, string>();

  constructor(private readonly deps: SkillBookDeps) {}

  add(skills: readonly SkillSetup[]): void {
    for (const s of skills) if (s.file) this.names.set(this.keyOf(s.file), s.name);
  }

  /** Know what's here now, beside what was: a past conversation may have read one that's gone. Never rejects. */
  async refresh(): Promise<void> {
    this.add(await this.deps.scan().catch(() => []));
  }

  /** The name of the skill a SKILL.md is, as Codex lists it. */
  nameOf(file: string): string | undefined {
    const real = this.deps.realOf(file);
    return this.names.get(this.keyOf(file)) ?? (real === undefined ? undefined : this.names.get(this.keyOf(real)));
  }

  private keyOf(file: string): string {
    const p = file.replaceAll('\\', '/');
    const plugin = /\/plugins\/cache\/([^/]+\/[^/]+)\/[^/]+\/(.+)$/.exec(p);
    if (plugin) return `plugin:${plugin[1]}/${plugin[2]}`;
    const at = p.indexOf('/.agents/skills/');
    const project = at > 0 ? this.deps.projectOf(file.slice(0, at)) : undefined;
    return project ? `project:${project}:${p.slice(at)}` : p;
  }
}
