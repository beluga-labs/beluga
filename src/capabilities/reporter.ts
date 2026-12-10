import type { CapabilityReport, ReportDays } from '../shared/capabilities.js';
import { type AgentSetup, buildReport } from './domain/report.js';
import type { ServerSetup, SkillSetup, ToolLoading } from './domain/setup.js';
import type { LoadLog } from './ports/load-log.js';
import type { UseLog } from './ports/use-log.js';

/** How one agent says what it has. */
export interface AgentSource {
  readonly runtime: string;
  readonly loading: () => ToolLoading;
  /** Its MCP servers now: asking starts it, and each of them. */
  readonly servers: () => Promise<readonly ServerSetup[]>;
  readonly skills: () => Promise<readonly SkillSetup[]>;
  /** The servers it has were there by then, at least. */
  readonly settledAt?: () => number | undefined;
}

export interface ReporterDeps {
  readonly log: UseLog;
  readonly loads: LoadLog;
  readonly agents: readonly AgentSource[];
  readonly importing?: () => boolean;
  readonly now?: () => number;
}

/** What your agents have is asked again this long after, or when the report is asked to. */
const FRESH_MS = 30 * 60_000;

/**
 * The report for the Usage tab. It answers at once with what's known, and asks your agents what
 * they have in the background: the screen asks again while `checking` is on.
 */
export class CapabilityReporter {
  private readonly asked = new Map<string, Pick<AgentSetup, 'servers' | 'skills'>>();
  private askedAt = -Infinity;
  private asking?: Promise<void>;

  constructor(private readonly deps: ReporterDeps) {}

  report(days: ReportDays, fresh = false): CapabilityReport {
    const now = this.now();
    if (!this.asking && (fresh || now - this.askedAt > FRESH_MS)) void this.ask();
    const { log, loads, agents } = this.deps;
    return buildReport({
      days,
      now,
      uses: log.all(),
      importing: this.deps.importing?.() ?? false,
      checking: Boolean(this.asking),
      agents: agents.map((a): AgentSetup => ({ runtime: a.runtime, loading: a.loading(), skills: [], ...this.asked.get(a.runtime), loadedServers: loads.servers(a.runtime), loadedSkills: loads.skills(a.runtime) })),
    });
  }

  /** Ask every agent now; while that's going, the same. Never throws. */
  ask(): Promise<void> {
    this.asking ??= Promise.all(this.deps.agents.map((a) => this.askOne(a)))
      .then(() => undefined)
      .finally(() => {
        this.askedAt = this.now();
        this.asking = undefined;
      });
    return this.asking;
  }

  private async askOne(agent: AgentSource): Promise<void> {
    const [servers, skills] = await Promise.all([agent.servers().catch(() => undefined), agent.skills().catch(() => [])]);
    this.asked.set(agent.runtime, { ...(servers ? { servers } : {}), skills });
    if (!servers) return;
    // Seen: from now on it's known since when each one is here.
    const now = this.now();
    this.deps.loads.add(agent.runtime, { at: Math.min(now, agent.settledAt?.() ?? now), servers: servers.map((s) => ({ name: s.row.name })), skills: [] });
    this.deps.loads.flush();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
