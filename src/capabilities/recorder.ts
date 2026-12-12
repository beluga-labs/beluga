import type { StepRecord } from '../shared/steps.js';
import { callKey, useOfSkill, useOfStep } from './domain/use.js';
import { capabilityOf } from './domain/capability.js';
import type { SkillBook } from './domain/skill-book.js';
import type { RunUses, TakenSkill, UseRun } from './ports/run-uses.js';
import type { UseLog } from './ports/use-log.js';

/**
 * A model of your own gives its calls ids that can come again in the same conversation, and its runs
 * write the same transcript as Claude's: its uses come from there (importer.ts), where each has its time.
 */
const FROM_TRANSCRIPT = 'local';

/**
 * Keeps which capability each of your runs used, from the steps every runtime already reports. It
 * only listens: nothing here can make a run fail, and nothing leaves this computer (usage
 * statistics are src/telemetry, apart from this).
 */

export interface RecorderDeps {
  readonly log: UseLog;
  /** The MCP servers known here, by name: they settle a name that could be split in two ways. */
  readonly servers: () => readonly string[];
  /** Codex's skills, by the files it opens. */
  readonly skills: Pick<SkillBook, 'nameOf'>;
  /** The project a folder belongs to: its own folder, when it's in one. */
  readonly projectOf: (cwd: string) => string | undefined;
  readonly now?: () => number;
}

export class CapabilityRecorder implements RunUses {
  constructor(private readonly deps: RecorderDeps) {}

  step(run: UseRun, step: StepRecord): void {
    try {
      if (step.kind !== 'tool' || !step.tool || run.runtime === FROM_TRANSCRIPT) return;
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

  skill(run: UseRun, taken: TakenSkill): void {
    try {
      const name = (taken.file ? this.deps.skills.nameOf(taken.file) : undefined) ?? taken.name;
      const use = name ? useOfSkill(name, taken.turn, (this.deps.now ?? Date.now)(), this.placeOf(run)) : undefined;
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
