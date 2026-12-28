import type { Run, RunSummary, Sentinel } from './model.js';

/**
 * What looks after a whale's work where it runs, when that is a factory (factory/doctor): it knows from
 * facts what is wrong there, puts right what is safe, and has the rest wait for a person.
 */
export interface PlaceCare {
  /** A run is about to start: what it needs is made ready. → why it waits instead (someone is asked once), if it does. */
  readonly before: (s: Sentinel, runs: readonly RunSummary[]) => Promise<string | undefined>;
  /** A run failed. `again`: the cause was there and is gone. `waits`: someone is asked, and it goes on by itself after. Undefined: nothing there explains it. */
  readonly failed: (s: Sentinel, run: Run, runs: readonly RunSummary[]) => Promise<{ readonly again: string } | { readonly waits: string } | undefined>;
  /** For its own agent: how things are there, and the safe fixes. Its owner's things only. */
  readonly check: (s: Sentinel) => Promise<string>;
  readonly fix: (s: Sentinel) => Promise<string>;
  /** What an agent there should know about the place. */
  readonly limits: () => readonly string[];
}
