import type { AgentBackend } from '../../agent/types.js';
import type { CatalogSources } from '../catalog.js';
import type { McpServer } from '../domain/server.js';
import type { SkillSetup } from '../domain/setup.js';
import { claudeConnectors, claudePermissions, claudeServerNames, claudeServers, connectorsOn, underYourClaudeRules } from './claude-servers.js';
import { type ClaudePlaces, claudeSettings } from './claude-settings.js';
import { codexServers } from './codex-servers.js';
import type { Connector } from './connector-link.js';

/** What your agents have set up, for the catalog: Claude's files, what Codex says of its own, and your claude.ai connectors. */

export interface OwnerSourcesDeps {
  readonly agent: () => Pick<AgentBackend, 'mcpEntries' | 'mcpConnectors'> | undefined;
  /** The variables a run in this folder gets: Beluga's environment with your saved ones over it. */
  readonly vars: (folder: string) => NodeJS.ProcessEnv;
  readonly home: string;
  /** `at`: the worktree the run works in. */
  readonly claudeSkills: (folder: string | undefined, at?: string) => Promise<readonly SkillSetup[]>;
  readonly codexSkills: (folder: string | undefined) => Promise<readonly SkillSetup[]>;
  /** A worktree's own Codex skills, from its folder. */
  readonly codexSkillsAt?: (at: string) => Promise<readonly SkillSetup[]>;
  /** What the search leaves out of the skills there, and why. */
  readonly skillsLeftOut?: (folder: string | undefined, at?: string) => Promise<readonly string[]>;
  /** When Codex's settings for a folder last changed. */
  readonly codexChanged?: (folder: string) => string;
  /** Your administrator gives Claude Code servers Beluga doesn't list. */
  readonly moreServers?: (folder: string | undefined) => boolean;
  readonly accounts: CatalogSources['accounts'];
  /** Your administrator's Claude settings (tests: somewhere else). */
  readonly managed?: string;
  readonly now?: () => number;
}

/** Codex starts a process to answer, and Claude Code a session: their answers are kept this long, then asked again while the old one still serves. */
const KEEP_MS = 60_000;

export function ownerSources(deps: OwnerSourcesDeps): CatalogSources {
  const keep = keeper(deps.now ?? Date.now);
  const placesOf = (folder: string): ClaudePlaces => ({ vars: deps.vars(folder), home: deps.home, ...(deps.managed ? { managed: deps.managed } : {}) });
  // A change in Codex's settings is another question: a server you just turned off is off at once.
  const codex = (at: string, fresh?: boolean): Promise<readonly McpServer[]> =>
    keep(`codex:${at}:${deps.codexChanged?.(at) ?? ''}`, async () => codexServers((await deps.agent()?.mcpEntries?.(at, 'codex')) ?? [], deps.vars(at), deps.home), fresh).then((found) => found ?? []);
  const listed = (fresh?: boolean): Promise<readonly Connector[] | undefined> => keep('connectors', async () => (await deps.agent()?.mcpConnectors?.()) ?? [], fresh);

  return {
    accounts: deps.accounts,
    ...(deps.skillsLeftOut ? { skillsLeftOut: deps.skillsLeftOut } : {}),
    rules: (folder) => claudePermissions(placesOf(folder ?? deps.home)),
    names: (folder) => claudeServerNames(placesOf(folder ?? deps.home)),
    async servers(folder, fresh) {
      const at = folder ?? deps.home;
      const places = placesOf(at);
      const [own, cloud] = await Promise.all([codex(at, fresh), connectorsOn(places) ? listed(fresh) : []]);
      return [...claudeServers(folder, places), ...underYourClaudeRules(own, places), ...claudeConnectors((cloud ?? []).map((c) => c.name), folder, places)];
    },
    async skills(folder, at) {
      const [claude, own, here] = await Promise.all([deps.claudeSkills(folder, at), keep(`skills:${folder ?? ''}`, () => deps.codexSkills(folder)), at && at !== folder ? deps.codexSkillsAt?.(at) : undefined]);
      const hidden = hiddenSkills(placesOf(folder ?? deps.home));
      // The worktree's own copy of a project's skill is the one the run means.
      const codexOwn = here ? [...here, ...(own ?? []).filter((s) => s.from !== 'project')] : (own ?? []);
      return [...claude.map((s) => (hidden.has(s.name) || (s.also !== undefined && hidden.has(s.also)) ? { ...s, manual: true as const } : s)), ...codexOwn];
    },
    async connectors() {
      if (deps.moreServers?.(undefined)) return undefined;
      return connectorsOn(placesOf(deps.home)) ? listed() : [];
    },
  };
}

/** Skills you hid from Claude in its settings: `skillOverrides` off, or only yours to start. */
function hiddenSkills(places: ClaudePlaces): ReadonlySet<string> {
  return new Set(claudeSettings(places).flatMap((s) => Object.entries((s.skillOverrides ?? {}) as Record<string, unknown>).flatMap(([name, how]) => (how === 'off' || how === 'user-invocable-only' ? [name] : []))));
}

/**
 * Answers kept, and asked for once at a time. An old one still serves while it's asked again, so no
 * run waits for it. An agent that can't answer gives undefined: the others still show, and the next
 * question asks it again.
 */
function keeper(now: () => number): <T>(key: string, ask: () => Promise<readonly T[]>, fresh?: boolean) => Promise<readonly T[] | undefined> {
  const kept = new Map<string, { at: number; answer: Promise<readonly unknown[] | undefined>; again?: boolean }>();
  return <T>(key: string, ask: () => Promise<readonly T[]>, fresh?: boolean) => {
    const start = (): Promise<readonly T[] | undefined> => ask().catch(() => undefined);
    const known = kept.get(key);
    if (known && !fresh) {
      if (now() - known.at >= KEEP_MS && !known.again) {
        known.again = true;
        void start().then((answer) => {
          if (kept.get(key) !== known) return;
          if (answer) kept.set(key, { at: now(), answer: Promise.resolve(answer) });
          else kept.delete(key);
        });
      }
      return known.answer as Promise<readonly T[] | undefined>;
    }
    const answer = start();
    const entry = { at: now(), answer };
    kept.set(key, entry);
    void answer.then((a) => a === undefined && kept.get(key) === entry && kept.delete(key));
    return answer;
  };
}
