import type { AgentRunInput } from '../agent/types.js';
import type { CapabilityCatalog, CatalogEntry } from './catalog.js';
import { Desk, type DeskEvent } from './desk.js';
import { isOwnRun, type RunFor } from './domain/own-run.js';
import type { SeenEvent } from './ports/switch-log.js';
import type { CapabilitySwitch } from './switch.js';

/** A run that is about to start. */
export interface SearchingRun extends RunFor {
  readonly channel: string;
  readonly runtime: string;
  /** The folder it works in. */
  readonly cwd?: string;
  readonly appsShown?: boolean;
  /** The agent's conversation it goes on with; none: a new one. */
  readonly session?: string;
}

/** What the agent host asks before each run of yours. */
export interface RunSearch {
  /** Opens the search for this run. Undefined: the run keeps its agent's own tools. */
  forRun(run: SearchingRun): AgentRunInput['capabilities'] | undefined;
}

export interface AgentSearchDeps {
  readonly choice: CapabilitySwitch;
  /** The list to search; undefined while Beluga's own connections are off. */
  readonly catalog: () => CapabilityCatalog | undefined;
  readonly rank: (words: string, entries: readonly CatalogEntry[]) => Promise<readonly string[]>;
  readonly projectOf: (cwd: string) => string | undefined;
  /** A line in that conversation. */
  readonly say: (channel: string, text: string) => void;
  readonly openMs?: number;
}

/** Longer than the catalog waits for servers that start. */
const OPEN_MS = 20_000;
const CHATS_MAX = 500;

/**
 * Gives a run of yours the search, when you switched to it. Anything that goes wrong leaves the run
 * with its agent's own tools, and its conversation hears why, once until it works again.
 */
export class AgentSearch implements RunSearch {
  /** Servers whose instructions a conversation has had. */
  private readonly told = new Map<string, Set<string>>();
  /** Conversations whose last search led to nothing so far. */
  private readonly open = new Set<string>();
  private readonly toldWhy = new Set<string>();
  /** The search broke during a run: the next one has its own tools. */
  private broken = false;

  constructor(private readonly deps: AgentSearchDeps) {}

  forRun(run: SearchingRun): AgentRunInput['capabilities'] | undefined {
    const folder = run.cwd ? this.deps.projectOf(run.cwd) : undefined;
    // With Beluga's own connections off there is no list to search, and you turned them off.
    if (!isOwnRun(run) || !this.deps.choice.onIn(folder) || !this.deps.catalog()) return undefined;
    return async (suites) => {
      try {
        if (this.broken) {
          this.broken = false;
          throw new Error('the search failed in the last run');
        }
        const catalog = this.deps.catalog();
        if (!catalog) return undefined;
        const own = await within(this.deps.openMs ?? OPEN_MS, catalog.forRun({ requester: run.requester, self: run.self, runtime: run.runtime, ...(folder ? { folder } : {}), ...(run.cwd ? { cwd: run.cwd } : {}), ...(run.appsShown ? { appsShown: true } : {}) }, suites));
        const desk = new Desk({ catalog: own, suites, rank: this.deps.rank, told: this.toldIn(run), seen: (event) => this.seen(run.channel, event), ...(run.session ? { session: () => run.session } : {}) });
        this.toldWhy.delete(run.channel);
        return desk;
      } catch (err) {
        if (!this.toldWhy.has(run.channel)) this.deps.say(run.channel, `This run has its agent’s own tools: Beluga’s search could not start (${err instanceof Error ? err.message : String(err)}).`);
        this.toldWhy.add(run.channel);
        return undefined;
      }
    };
  }

  private toldIn(run: SearchingRun): Set<string> {
    const had = run.session ? this.told.get(run.channel) : undefined;
    const told = had ?? new Set<string>();
    this.told.delete(run.channel);
    this.told.set(run.channel, told);
    for (const old of this.told.keys()) if (this.told.size > CHATS_MAX) this.told.delete(old);
    return told;
  }

  private seen(channel: string, event: DeskEvent): void {
    if (event === 'broken') {
      this.broken = true;
      return;
    }
    const counts: SeenEvent[] = [];
    if (event === 'find') {
      if (this.open.has(channel)) counts.push('unused');
      this.open.add(channel);
      counts.push('finds');
    } else if (event === 'unknown') counts.push('unknown');
    else {
      this.open.delete(channel);
      counts.push('calls', ...(event === 'failed' ? (['failed'] as const) : []));
    }
    const { seen } = this.deps.choice.choice;
    this.deps.choice.change({ seen: { ...seen, ...Object.fromEntries(counts.map((c) => [c, seen[c] + 1])) } });
  }
}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('your servers took too long')), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
