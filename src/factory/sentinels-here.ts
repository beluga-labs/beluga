import { createHash } from 'node:crypto';
import type { Sentinels } from '../core/sentinel/sentinels.js';
import type { Store } from '../core/store.js';
import { type RunSummary, type Sentinel, STEP_OUTPUT_IN_STATE, firstLine, isLive } from '../core/sentinel/model.js';
import { SYNC_REPORT_MAX, SYNC_RUNS_MAX, type SyncEntryOf, type SyncedMetric, type SyncedRun, runForTeam, runStamp, sentinelForTeam } from '../core/sentinel/sync-model.js';
import type { AskedBy } from '../shared/asked-by.js';
import type { RunsWith } from '../shared/factory.js';
import { SENTINEL_NOT_HERE, memberOf } from './sentinel-rule.js';

/**
 * The factory's side of its members' sentinels: whose each is, how the member's own computers and
 * the teammates who follow one take a copy, and what happens to them when their owner leaves. What a
 * member may take is decided by `heard` (service.ts hears): this only shapes it.
 */

export interface HeardSentinel {
  readonly id: string;
  readonly mine: boolean;
}

export interface FactorySentinelsDeps {
  readonly sentinels: Sentinels;
  readonly store: Pick<Store, 'getState'>;
  /** The sentinels `peer`'s app keeps a copy of. */
  readonly heard: (peer: string) => readonly HeardSentinel[];
  /** A member's name. */
  readonly nameOf: (peer: string) => string | undefined;
  readonly access: (id: string) => 'private' | 'claimed';
  readonly runsWith: (key: string) => RunsWith | undefined;
}

export class FactorySentinels {
  constructor(private readonly deps: FactorySentinelsDeps) {}

  /** A sentinel with its owner: by its id or name, or by the id of a run of it, whichever the call means. */
  find(ref: string, by: 'sentinel' | 'run'): { readonly id: string; readonly owner: string } | undefined {
    const s = by === 'run' ? this.deps.sentinels.ofRun(ref) : this.deps.sentinels.get(ref);
    return s && { id: s.id, owner: memberOf(s) };
  }

  owners(): Array<{ readonly id: string; readonly owner: string }> {
    return this.deps.sentinels.list().map((s) => ({ id: s.id, owner: memberOf(s) }));
  }

  rows(): Array<{ readonly id: string; readonly name: string; readonly owner: string; readonly project?: string; readonly running: boolean }> {
    const { projects, sentinel } = this.deps.store.getState();
    const going = new Set(sentinel.runs.filter((r) => isLive(r.state)).map((r) => r.sentinelId));
    return this.deps.sentinels.list().map((s) => {
      const project = projects.find((p) => p.id === s.projectId)?.name;
      return { id: s.id, name: s.name, owner: memberOf(s), ...(project ? { project } : {}), running: going.has(s.id) };
    });
  }

  /** Differs once anything in these copies did: a member's app then takes what's new. */
  rev(heard: readonly HeardSentinel[]): string {
    const { sentinel } = this.deps.store.getState();
    const last = new Map(sentinel.runs.map((r) => [r.sentinelId, r]));
    const counts = new Map<string, number>();
    for (const r of sentinel.runs) counts.set(r.sentinelId, (counts.get(r.sentinelId) ?? 0) + 1);
    const hash = createHash('sha256');
    for (const h of heard) {
      const s = this.deps.sentinels.get(h.id);
      const run = last.get(h.id);
      hash.update(JSON.stringify([h.id, h.mine, s?.updatedAt, s?.paused, s?.failures, s?.lastScheduledAt, this.deps.access(h.id), run?.id, run && runStamp(run), counts.get(h.id), sentinel.troubles?.[h.id]]));
    }
    return hash.digest('hex').slice(0, 16);
  }

  // ---- what a member's app takes

  async list(peer: string): Promise<{ readonly v: 1; readonly items: readonly SyncEntryOf[] }> {
    const state = this.deps.sentinels.state();
    const items = await Promise.all(
      this.deps.heard(peer).map(async ({ id, mine }): Promise<SyncEntryOf | undefined> => {
        const s = this.deps.sentinels.get(id);
        if (!s) return undefined;
        const project = await this.deps.sentinels.projectRef(s.projectId);
        const { askedBy: _a, ...own } = s;
        const nextAt = state.nextAt[id];
        const trouble = mine ? state.troubles?.[id] : undefined;
        const runsWith = mine ? this.deps.runsWith(`sentinel:${id}`) : undefined;
        return {
          sentinel: mine ? own : sentinelForTeam(s),
          mine,
          owner: this.deps.nameOf(memberOf(s)) ?? '',
          access: this.deps.access(id),
          ...(project ? { project: mine ? project : { name: project.name } } : {}),
          ...(nextAt !== undefined ? { nextAt } : {}),
          ...(trouble ? { trouble } : {}),
          ...(runsWith ? { runsWith } : {}),
          runs: [...this.deps.sentinels.runsOf(id)].reverse().map((r) => [r.id, runStamp(r)] as const),
          metrics: Object.values(state.metrics?.[id] ?? {}).map((m) => [m.name, m.rowsAt ?? m.points.at(-1)?.at ?? 0] as const),
        };
      }),
    );
    return { v: 1, items: items.filter((x): x is SyncEntryOf => x !== undefined) };
  }

  runs(peer: string, ids: readonly string[]): SyncedRun[] {
    const heard = new Map(this.deps.heard(peer).map((h) => [h.id, h]));
    return ids.slice(0, SYNC_RUNS_MAX).flatMap((id): SyncedRun[] => {
      const s = this.deps.sentinels.ofRun(id);
      const h = s && heard.get(s.id);
      if (!s || !h) return [];
      const { run, report } = this.deps.sentinels.runGet(id);
      const { payload: _p, ...trigger } = run.trigger;
      const summary: RunSummary = { ...run, trigger, steps: run.steps.map(({ output: _o, ...st }) => st) };
      const text = report === undefined ? {} : { report: report.slice(0, SYNC_REPORT_MAX) };
      if (!h.mine) return [{ run: runForTeam(summary, this.deps.nameOf(memberOf(s)) ?? 'Its owner'), ...text }];
      return [{ run: summary, ...text, outputs: run.steps.map((st) => st.output?.slice(0, STEP_OUTPUT_IN_STATE) ?? null) }];
    });
  }

  metric(peer: string, id: string, name: string, since?: number): SyncedMetric {
    const h = this.deps.heard(peer).find((x) => x.id === id);
    if (!h) throw new Error(SENTINEL_NOT_HERE);
    const { metric, lines } = this.deps.sentinels.metricRead(id, name, since);
    // A document's or a button's cell opens only on the owner's page: a teammate gets the rows as text.
    const { columnTypes: _c, ...plain } = metric;
    return { metric: h.mine ? metric : plain, lines };
  }

  // ---- its owner left

  /** Every sentinel of `from` stops and goes to `to` (an admin), paused; with nobody to take them, they're the factory's, paused. */
  handOver(from: string, to: AskedBy | undefined): void {
    for (const s of this.deps.sentinels.list()) if (memberOf(s) === from) this.deps.sentinels.handTo(s.id, to, `Paused: ${firstLine(this.nameWas(s), 80)} left this factory`);
  }

  private nameWas = (s: Sentinel): string => s.askedBy?.name || 'its owner';
}

/** The factory's sentinels serving a session, for the API (sentinel.syncList and the rest). */
const all = new WeakMap<object, FactorySentinels>();
export const attachFactorySentinels = (session: object, s: FactorySentinels): void => void all.set(session, s);
export const factorySentinelsOf = (session: object): FactorySentinels | undefined => all.get(session);
export function needFactorySentinels(session: object): FactorySentinels {
  const s = all.get(session);
  if (!s) throw new Error('This computer isn’t a factory.');
  return s;
}
