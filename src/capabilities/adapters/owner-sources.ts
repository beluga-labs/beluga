import type { AgentBackend } from '../../agent/types.js';
import type { CatalogSources } from '../catalog.js';
import type { McpServer } from '../domain/server.js';
import type { SkillSetup } from '../domain/setup.js';
import { claudeConnectors, claudePermissions, claudeServers, connectorsOn } from './claude-servers.js';
import { type ClaudePlaces, claudeSettings } from './claude-settings.js';
import { codexServers } from './codex-servers.js';
import type { Connector } from './connector-link.js';

/** What your agents have set up, for the catalog: Claude's files, what Codex says of its own, and your claude.ai connectors. */

export interface OwnerSourcesDeps {
  readonly agent: () => Pick<AgentBackend, 'mcpEntries' | 'mcpConnectors'> | undefined;
  /** The variables a run in this folder gets: Beluga's environment with your saved ones over it. */
  readonly vars: (folder: string) => NodeJS.ProcessEnv;
  readonly home: string;
  readonly claudeSkills: (folder: string | undefined) => Promise<readonly SkillSetup[]>;
  readonly codexSkills: (folder: string | undefined) => Promise<readonly SkillSetup[]>;
  readonly accounts: CatalogSources['accounts'];
  /** Your administrator's Claude settings (tests: somewhere else). */
  readonly managed?: string;
  readonly now?: () => number;
}

/** Codex starts a process to answer, and Claude Code a session: their answers are kept this long. */
const KEEP_MS = 60_000;

export function ownerSources(deps: OwnerSourcesDeps): CatalogSources {
  const keep = keeper(deps.now ?? Date.now);
  const placesOf = (folder: string): ClaudePlaces => ({ vars: deps.vars(folder), home: deps.home, ...(deps.managed ? { managed: deps.managed } : {}) });
  const codex = (at: string, fresh?: boolean): Promise<readonly McpServer[]> =>
    keep(`codex:${at}`, async () => codexServers((await deps.agent()?.mcpEntries?.(at, 'codex')) ?? [], deps.vars(at), deps.home), fresh);
  const connectors = (fresh?: boolean): Promise<readonly Connector[]> => keep('connectors', async () => (await deps.agent()?.mcpConnectors?.()) ?? [], fresh);

  return {
    accounts: deps.accounts,
    rules: (folder) => claudePermissions(placesOf(folder ?? deps.home)),
    async servers(folder, fresh) {
      const at = folder ?? deps.home;
      const places = placesOf(at);
      const [own, cloud] = await Promise.all([codex(at, fresh), connectorsOn(places) ? connectors(fresh) : []]);
      return [...claudeServers(folder, places), ...own, ...claudeConnectors(cloud.map((c) => c.name), folder, places)];
    },
    async skills(folder) {
      const [claude, own] = await Promise.all([deps.claudeSkills(folder), keep(`skills:${folder ?? ''}`, () => deps.codexSkills(folder))]);
      const hidden = hiddenSkills(placesOf(folder ?? deps.home));
      return [...claude.map((s) => (hidden.has(s.name) ? { ...s, manual: true as const } : s)), ...own];
    },
  };
}

/** Skills you hid from Claude in its settings: `skillOverrides` off, or only yours to start. */
function hiddenSkills(places: ClaudePlaces): ReadonlySet<string> {
  return new Set(claudeSettings(places).flatMap((s) => Object.entries((s.skillOverrides ?? {}) as Record<string, unknown>).flatMap(([name, how]) => (how === 'off' || how === 'user-invocable-only' ? [name] : []))));
}

/** Answers kept for a while, and asked for once at a time. An agent that can't answer has nothing: the others still show. */
function keeper(now: () => number): <T>(key: string, ask: () => Promise<readonly T[]>, fresh?: boolean) => Promise<readonly T[]> {
  const kept = new Map<string, { at: number; answer: Promise<readonly unknown[]> }>();
  return <T>(key: string, ask: () => Promise<readonly T[]>, fresh?: boolean) => {
    const known = kept.get(key);
    if (known && !fresh && now() - known.at < KEEP_MS) return known.answer as Promise<readonly T[]>;
    const answer = ask().catch(() => []);
    kept.set(key, { at: now(), answer });
    return answer;
  };
}
