import type { StepRecord } from '../shared/steps.js';
import { callKey, useOfSkill, useOfStep } from './domain/use.js';
import { capabilityOf } from './domain/capability.js';
import type { RunUses, UseRun } from './ports/run-uses.js';
import type { UseLog } from './ports/use-log.js';

/**
 * Keeps which capability each of your runs used, from the steps every runtime already reports. It
 * only listens: nothing here can make a run fail, and nothing leaves this computer (usage
 * statistics are src/telemetry, apart from this).
 */

export interface RecorderDeps {
  readonly log: UseLog;
  /** The MCP servers known here, by name: they settle a name that could be split in two ways. */
  readonly servers: () => readonly string[];
  /** The project a folder belongs to: its own folder, when it's in one. */
  readonly projectOf: (cwd: string) => string | undefined;
  readonly now?: () => number;
}

export class CapabilityRecorder implements RunUses {
  constructor(private readonly deps: RecorderDeps) {}

  step(run: UseRun, step: StepRecord): void {
    try {
      if (step.kind !== 'tool' || !step.tool) return;
      if (!run.own) {
        if (capabilityOf(step.tool, step.input, this.deps.servers())) this.deps.log.leaveOut(callKey(step.id, { runtime: run.runtime, run: run.id }));
        return;
      }
      // Kept once, when it ended: a step reports itself again as it goes.
      if (step.status === 'running') return;
      const use = useOfStep(step, this.placeOf(run), this.deps.servers());
      if (use) this.deps.log.put(use);
    } catch {
      // Never the run's problem.
    }
  }

  skill(run: UseRun, name: string, turn: string): void {
    try {
      const use = useOfSkill(name, turn, (this.deps.now ?? Date.now)(), this.placeOf(run));
      if (!use) return;
      if (run.own) this.deps.log.put(use);
      else this.deps.log.leaveOut(use.call);
    } catch {
      // Never the run's problem.
    }
  }

  private placeOf(run: UseRun): { runtime: string; run: string; project?: string } {
    const project = run.cwd ? (this.deps.projectOf(run.cwd) ?? run.cwd) : undefined;
    return { runtime: run.runtime, run: run.id, ...(project ? { project } : {}) };
  }
}
