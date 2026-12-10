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

export interface TakenSkill {
  readonly turn: string;
  readonly name?: string;
  readonly file?: string;
}

/** What the agent host tells of each run. Never throws, and never keeps a run waiting. */
export interface RunUses {
  /** A message went into that run: the words you typed, or none when they aren't yours. */
  said(run: UseRun, words: string | undefined): void;
  step(run: UseRun, step: StepRecord): void;
  /** Codex took in a skill in that turn: given with a message (`name`), or a SKILL.md it opened by itself (`file`). */
  skill(run: UseRun, skill: TakenSkill): void;
}
