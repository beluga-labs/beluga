import { AsyncLocalStorage } from 'node:async_hooks';
import type { Asker, WorkClock } from '../stats/work-clock.js';

/** How often a turn in line looks for a free slot. */
const LOOK_MS = 200;
/** A turn whose wait is over goes on after this long in line, slot or not: its tool call must not time out. */
export const RETURN_WAIT_MS = 10 * 60_000;

/** One turn's slot. */
export interface RunHold {
  /** Gives the slot back for good. Doing it again changes nothing. */
  release(): void;
  /** Given back. */
  readonly over: boolean;
  /** Takes one again after giving it back, for more work of the same turn's run. */
  again(): void;
  /** Works on something that sends nothing for this turn (a person's answer, another chat's): the slot is free meanwhile. */
  whileWaiting<T>(work: () => Promise<T>): Promise<T>;
  /** Counts how long the turn's run works (your stats): not while it waits for you (see whileAsking). */
  clock?: WorkClock;
}

/**
 * How many agent turns work here at once. Normally a limit on the conversations in line (prefs.parallelRuns),
 * past which urgent messages, plan heads, dialogues and friends' requests still go. With `single` (low-bandwidth
 * mode) every turn counts and one goes at a time, and one that only waits lends its slot, so a turn waiting
 * for another can never block it.
 */
export class RunSlots {
  private inLine = 0;
  private beside = 0;
  /** Turns that only wait now, or are on their way back from it. Counted always: the mode may come on meanwhile. */
  private lent = 0;
  /** Of those, the ones on their way back: before anything new starts. */
  private returning = 0;

  constructor(
    private readonly limit: () => number,
    private readonly single: () => boolean,
    private readonly returnWaitMs = RETURN_WAIT_MS,
  ) {}

  get running(): number {
    return this.single() ? this.inLine + this.beside - this.lent : this.inLine;
  }

  get max(): number {
    return this.single() ? 1 : this.limit();
  }

  get full(): boolean {
    return this.running >= this.max || (this.single() && this.returning > 0);
  }

  /** Starts a turn now. `beside`: one that the normal limit doesn't count. */
  take(beside = false): RunHold {
    let over = false;
    let lent = false;
    let waits = 0;
    const add = (n: 1 | -1): void => {
      if (beside) this.beside += n;
      else this.inLine += n;
    };
    const lend = (on: boolean): void => {
      if (lent === on) return;
      lent = on;
      this.lent += on ? 1 : -1;
    };
    const comeBack = async (): Promise<void> => {
      this.returning++;
      try {
        for (let waited = 0; !over && lent && waits === 0 && this.single() && this.running >= 1 && waited < this.returnWaitMs; waited += LOOK_MS) await pause();
      } finally {
        this.returning--;
      }
      if (!over && waits === 0) lend(false);
    };
    add(1);
    return {
      get over() {
        return over;
      },
      again: () => {
        if (!over) return;
        over = false;
        add(1);
        // A wait that began before still only waits.
        if (waits > 0) lend(true);
      },
      release: () => {
        if (over) return;
        over = true;
        lend(false);
        add(-1);
      },
      whileWaiting: async (work) => {
        // Counted also while the slot is given back: the turn may take one again meanwhile.
        waits++;
        if (!over) lend(true);
        try {
          return await work();
        } finally {
          waits--;
          if (waits === 0 && !over) await comeBack();
        }
      },
    };
  }

  /** Waits for a slot when one turn goes at a time, for a turn that has no conversation's queue. Undefined: stopped while in line. */
  async enter(signal: AbortSignal): Promise<RunHold | undefined> {
    while (this.single() && this.full) {
      if (signal.aborted) return undefined;
      await pause();
    }
    return signal.aborted ? undefined : this.take(true);
  }
}

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, LOOK_MS));

const turn = new AsyncLocalStorage<RunHold>();

/** `work` is this turn's: a tool it calls finds its slot (see whileWaiting). */
export const inTurn = <T>(hold: RunHold, work: () => T): T => turn.run(hold, work);

/** A tool call that only waits: its turn's slot is free meanwhile. Outside a turn it just runs. */
export const whileWaiting = <T>(work: () => Promise<T>): Promise<T> => turn.getStore()?.whileWaiting(work) ?? work();

/** As whileWaiting, for a wait on your answer: it isn't agent time either. */
export function whileAsking<T>(work: () => Promise<T>, who: Asker, hold = turn.getStore()): Promise<T> {
  if (!hold) return work();
  return hold.whileWaiting(() => hold.clock?.whileAsking(work, who) ?? work());
}
