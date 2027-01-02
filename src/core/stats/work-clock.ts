/**
 * How long one run's agents really worked. A run stays open for more than that: for a command it left
 * running after its answer, for your answer to a question or an Allow card, while the computer
 * sleeps. Later messages answered in the same open run share its clock, so no minute counts twice.
 */
import { LateWatch } from '../awake-clock.js';

/** Counted this often while it runs, so each day gets its own part and a crash loses little. */
export const TICK_MS = 60_000;
/** A run that says nothing for this long stops counting: as long as Beluga waits for background agents. */
export const SILENT_MS = 3 * 3_600_000;

/** Who waits for you: the run's main agent (a question, a plan), or whichever agent wants to use a tool. */
export type Asker = 'main' | 'any';

export class WorkClock {
  /** In a turn, or its background agents work (the runtime says: AgentRunInput.onWorking). */
  private on = true;
  private stopped = false;
  private readonly asking: Record<Asker, number> = { main: 0, any: 0 };
  /** Its sub-agents at work, from the run's `sub` events. */
  private readonly agents = new Set<string>();
  /** Counted since the run last said something. */
  private silent = 0;
  private at: number;
  private readonly late: LateWatch;
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly report: (ms: number) => void,
    private readonly now: () => number = Date.now,
  ) {
    this.at = now();
    this.late = new LateWatch(TICK_MS, () => this.at);
    this.timer = setInterval(() => this.count(), TICK_MS);
    this.timer.unref();
  }

  /** Waiting for you, unless more agents are at work than ask. */
  private get working(): boolean {
    if (!this.on) return false;
    return !(this.asking.main || this.asking.any) || this.agents.size > this.asking.any;
  }

  /** Reports the time since the last look, if it was work. Called before anything here changes. */
  private count(): void {
    if (this.stopped) return;
    const before = this.at;
    this.at = this.now();
    const ms = this.at - before - this.late.look().slept;
    if (!this.working || ms <= 0) return;
    const counted = Math.min(ms, Math.max(0, SILENT_MS - this.silent));
    this.silent += ms;
    if (counted > 0) this.report(counted);
  }

  /** The runtime says whether an agent works now, or the run is only open for what it left running. */
  turn(on: boolean): void {
    this.silent = 0;
    if (on === this.on) return;
    this.count();
    this.on = on;
  }

  /** The run said something (`sub`: a sub-agent's event, as JSON). */
  heard(event: string, text: string): void {
    this.silent = 0;
    if (event !== 'sub') return;
    try {
      const { id, phase, kind } = JSON.parse(text) as { id?: string; phase?: string; kind?: string };
      if (!id || (phase !== 'start' && phase !== 'done')) return;
      this.count();
      if (phase === 'start' && kind !== 'background') this.agents.add(id);
      else this.agents.delete(id);
    } catch {
      // Not an event Beluga knows: it says nothing about who works.
    }
  }

  async whileAsking<T>(work: () => Promise<T>, who: Asker): Promise<T> {
    this.count();
    this.asking[who]++;
    try {
      return await work();
    } finally {
      this.count();
      this.asking[who]--;
      this.silent = 0;
    }
  }

  stop(): void {
    this.count();
    this.stopped = true;
    clearInterval(this.timer);
  }
}
