import type { StepRecord } from '../../shared/steps.js';

/** The run a step belongs to, as its host knows it. */
export interface UseRun {
  /** You asked for it, on this computer: not a friend, a guest or an external agent. */
  readonly own: boolean;
  readonly runtime: string;
  readonly id: string;
  /** The folder it works in. */
  readonly cwd?: string;
}

/** What the agent host tells of each run. Never throws. */
export interface RunUses {
  step(run: UseRun, step: StepRecord): void;
  /** A skill that went in with a message, in that turn (Codex). */
  skill(run: UseRun, name: string, turn: string): void;
}
