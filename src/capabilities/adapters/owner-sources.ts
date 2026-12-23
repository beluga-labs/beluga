import type { AgentBackend } from '../../agent/types.js';
import type { CatalogSources } from '../catalog.js';
import type { McpServer } from '../domain/server.js';
import { claudeServers, underYourClaudeRules } from './claude-servers.js';
import type { ClaudePlaces } from './claude-settings.js';
import { codexServers } from './codex-servers.js';

/** The MCP servers your agents have set up: Claude's files, and what Codex says of its own. Your claude.ai connectors stay with Claude Code. */

export interface OwnerSourcesDeps {
  readonly agent: () => Pick<AgentBackend, 'mcpEntries'> | undefined;
  /** The variables a run in this folder gets: Beluga's environment with your saved ones over it. */
  readonly vars: (folder: string) => NodeJS.ProcessEnv;
  readonly home: string;
  readonly accounts: CatalogSources['accounts'];
  /** Your administrator's Claude settings (tests: somewhere else). */
  readonly managed?: string;
  readonly now?: () => number;
}

/** Codex starts a process to answer: its answer is kept this long. */
const KEEP_MS = 60_000;

export function ownerSources(deps: OwnerSourcesDeps): CatalogSources {
  const keep = keeper<McpServer>(deps.now ?? Date.now);
  const codex = (at: string, fresh?: boolean): Promise<readonly McpServer[]> =>
    keep(at, async () => codexServers((await deps.agent()?.mcpEntries?.(at, 'codex')) ?? [], deps.vars(at), deps.home), fresh);
  return {
    accounts: deps.accounts,
    async servers(folder, fresh) {
      const at = folder ?? deps.home;
      const places: ClaudePlaces = { vars: deps.vars(at), home: deps.home, ...(deps.managed ? { managed: deps.managed } : {}) };
      return [...claudeServers(folder, places), ...underYourClaudeRules(await codex(at, fresh), places)];
    },
  };
}

/** Answers kept for a while, and asked for once at a time. An agent that can't answer has nothing: the others still show. */
function keeper<T>(now: () => number): (key: string, ask: () => Promise<readonly T[]>, fresh?: boolean) => Promise<readonly T[]> {
  const kept = new Map<string, { at: number; answer: Promise<readonly T[]> }>();
  return (key, ask, fresh) => {
    const known = kept.get(key);
    if (known && !fresh && now() - known.at < KEEP_MS) return known.answer;
    const answer = ask().catch(() => []);
    kept.set(key, { at: now(), answer });
    return answer;
  };
}
