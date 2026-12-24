import { AsyncLocalStorage } from 'node:async_hooks';
import { realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * Who works in a project's main folder now: a run of yours that works freely there (Settings ›
 * Agent › Chats in a main folder), or Beluga changing its files (a merge, an update, a task's turn).
 * Never both: Beluga puts files back as they were when a merge stops, over what a run just wrote.
 */

interface OpenRun {
  readonly dir: string;
  readonly channel: string;
  readonly name: string;
  /** Unset: until it leaves. An agent's own terminal has no end Beluga is told of, so it is asked. */
  readonly still?: () => boolean;
  /** Whether it works now (a terminal waits for words most of the time). Unset: all the time it is here. */
  readonly working?: () => boolean;
}

/** The run whose own tool asks Beluga for the change: it waits for the answer, so it isn't in the way. */
const asking = new AsyncLocalStorage<string>();

export const askedByRun = <T>(channel: string, work: () => T): T => asking.run(channel, work);

/** For a run itself: what Beluga does because of it (the work a merge frees, say) isn't its own tool's. */
export const outsideRun = <T>(work: () => T): T => asking.exit(work);

/** How often a change that waits looks whether the folder is free. */
const LOOK_MS = 1_000;

/** Beluga can't change a folder now: a run works there. */
export class FolderInUseByRun extends Error {}

export class FolderUse {
  private readonly runs = new Set<OpenRun>();
  private readonly changes = new Map<Promise<unknown>, string>();

  /** A run starts working freely in `dir`: from now on nothing else changes it, and what already does ends first. → call it when the run is over. */
  async enter(dir: string, channel: string, name: string, still?: () => boolean, working?: () => boolean): Promise<() => void> {
    const run: OpenRun = { dir: real(dir), channel, name, ...(still ? { still } : {}), ...(working ? { working } : {}) };
    this.runs.add(run);
    await Promise.allSettled([...this.changes].filter(([, root]) => overlaps(root, run.dir)).map(([job]) => job));
    return () => void this.runs.delete(run);
  }

  /** Why Beluga can't change the files of `root` now: the chat that works there. */
  busy(root: string): string | undefined {
    const at = real(root);
    for (const run of [...this.runs]) {
      if (run.still && !run.still()) this.runs.delete(run);
      else if (overlaps(at, run.dir) && run.channel !== asking.getStore() && (run.working?.() ?? true)) return `The agent of “${run.name}” works in the main folder now. Let it finish or stop it, then try again.`;
    }
    return undefined;
  }

  /** Resolves once no run works in `root`. */
  async whenFree(root: string): Promise<void> {
    while (outsideRun(() => this.busy(root))) await new Promise<void>((r) => setTimeout(r, LOOK_MS).unref());
  }

  /** Change the files of `root`, or say why not now. */
  async change<T>(root: string, job: () => Promise<T>): Promise<T> {
    const why = this.busy(root);
    if (why) throw new FolderInUseByRun(why);
    const work = job();
    this.changes.set(work, real(root));
    try {
      return await work;
    } finally {
      this.changes.delete(work);
    }
  }
}

const overlaps = (a: string, b: string): boolean => inside(a, b) || inside(b, a);

function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function real(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return path.resolve(dir);
  }
}
