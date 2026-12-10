import type { Ask } from '../domain/ask.js';
import type { AskResult } from '../domain/compare.js';

/** Where asks and what each method made of them are kept: private, for a limited time, and only while the experiment is on. */
export interface AskLog {
  /** Keep an ask, or the calls one got since. True: something new. */
  put(ask: Ask): boolean;
  /** In time order. */
  all(): readonly Ask[];
  resultOf(id: string): AskResult | undefined;
  /** What the methods made of an ask. Goes when the ask gets another call. */
  settle(id: string, result: AskResult): void;
  /** Forget what a decision model other than this one made of them, or refused. */
  keepDecisionsOf(model: string | undefined): void;
  flush(): void;
  /** Forget everything, on disk too. */
  clear(): void;
}
