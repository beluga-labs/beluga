import type { CapabilityUse } from '../domain/use.js';

/** Where uses are kept. A failure to write never throws. */
export interface UseLog {
  /** Keep one use. A call already kept as ended stays as it is; one kept unfinished takes its end. True: something changed. */
  put(use: CapabilityUse): boolean;
  /** A call that isn't yours (a friend's, a guest's, an external agent's): its transcript is on this computer, and it must not count. */
  leaveOut(call: string): void;
  get(call: string): CapabilityUse | undefined;
  all(): readonly CapabilityUse[];
  /** Uses before this were dropped for size, and are not taken again (0: none dropped). */
  readonly from: number;
  /** Write what waits. False: it couldn't, and waits on. */
  flush(): boolean;
}
