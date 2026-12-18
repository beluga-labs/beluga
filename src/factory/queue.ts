import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  type EndpointGate,
  type EndpointSample,
  type Gate,
  type Judged,
  type PressurePort,
  RESOURCE_WORDS,
  judge,
  newEndpointGate,
  newGate,
  stepEndpoint,
  stepGate,
} from './pressure.js';

/**
 * A factory's queue (BLG-1525): how many runs start at once, and who goes next. The agent host's
 * pump (core/agent-host.ts) asks it before each run on a factory; outside a factory none is
 * attached and prefs.parallelRuns holds as it always did.
 *
 * Two kinds of gate, each with a limit that moves by itself (pressure.ts) unless an admin pins it:
 * the computer (every run, on a subscription too: each is processes, memory and builds here), and
 * each local model server. The order when something waits: the oldest waiting item of the member
 * who runs the least, so one person with fifty tasks can't starve the others; with nobody else
 * waiting they get every slot. The order and the learned limits are kept in the factory's own file.
 *
 * It never stops running work to make room.
 */

/** One waiting at a gate: whose it is, and since when. */
export interface Waiter {
  readonly key: string;
  readonly owner: string;
  readonly at: number;
}

/** Who goes next: the member running the least, their oldest first; ties to the oldest item. */
export function nextUp(waiting: readonly Waiter[], runningBy: Readonly<Record<string, number>>): string | undefined {
  return [...waiting].sort((a, b) => (runningBy[a.owner] ?? 0) - (runningBy[b.owner] ?? 0) || a.at - b.at || a.key.localeCompare(b.key))[0]?.key;
}

/** Readings kept to decide on (a minute at one every five seconds). */
const WINDOW = 12;
const SAMPLES = 60;
/** The computer's limit before it has learned one. */
export const COMPUTER_START = 4;
/** A waiting conversation asks again about every 200 ms (the pump): one that didn't for this long isn't waiting any more. */
const ASKED_MS = 2_000;

const GateFile = z.object({
  limit: z.number().int().min(1).max(64),
  pinned: z.number().int().min(1).max(64).optional(),
  ceiling: z.number().int().min(1).max(64).optional(),
  changedAt: z.number(),
  plateau: z.number().int().min(1).max(64).optional(),
  history: z.array(z.object({ at: z.number(), limit: z.number() })).max(200).catch([]),
});
const QueueFile = z.object({
  waiting: z.array(z.object({ key: z.string().min(1).max(200), owner: z.string().min(1).max(200), at: z.number() })).max(5000).catch([]),
  computer: GateFile.optional().catch(undefined),
  endpoints: z.record(z.string().max(400), GateFile).catch({}),
});

export interface FactoryQueueDeps {
  /** The factory's name, as its members read it ("build-box"). */
  readonly name: string;
  /** Where its file is kept; undefined: kept in memory only. */
  readonly dir?: string;
  readonly now?: () => number;
  /** Whose work a conversation is (its item's owner, never whoever sent the last message). */
  readonly ownerOf?: (channel: string) => string | undefined;
  /** The local model server a conversation runs on, and whether it takes several requests at once; undefined: none. */
  readonly endpointOf?: (channel: string) => { readonly url: string; readonly parallel: boolean } | undefined;
}

/** May a conversation's next run start now; if not, why, in plain words. */
export type Admission = { readonly go: true } | { readonly go: false; readonly why: string; readonly limit: number; readonly running: number };

export class FactoryQueue {
  private computer: Gate;
  private readonly endpoints = new Map<string, EndpointGate>();
  private readonly waiting = new Map<string, Waiter>();
  /** Where kept items were in line before a restart: they keep their place when they come back. */
  private readonly before = new Map<string, Waiter>();
  private readonly running = new Map<string, { readonly owner: string; readonly endpoint?: string }>();
  private readonly window: Judged[] = [];
  private readonly samples = new Map<string, EndpointSample[]>();
  private timer?: NodeJS.Timeout;
  /** When each waiting one last asked to start. */
  private readonly asked = new Map<string, number>();
  private slots = 0;

  constructor(private readonly deps: FactoryQueueDeps) {
    const kept = this.read();
    this.computer = kept?.computer ?? newGate(COMPUTER_START, this.now);
    for (const [url, g] of Object.entries(kept?.endpoints ?? {})) this.endpoints.set(url, g);
    for (const w of kept?.waiting ?? []) this.before.set(w.key, w);
  }

  private get now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ---- what the pump asks and tells

  /** A conversation's next run waits for a slot (said again each time it asks: its place stays). */
  wait(key: string, owner?: string): void {
    if (this.waiting.has(key)) return;
    const was = this.before.get(key);
    this.waiting.set(key, { key, owner: this.deps.ownerOf?.(key) ?? owner ?? was?.owner ?? key, at: was?.at ?? this.now });
    this.before.delete(key);
    this.save();
  }

  /** It won't run after all (dropped, the chat gone). */
  leave(key: string): void {
    this.asked.delete(key);
    if (this.waiting.delete(key)) this.save();
  }

  admit(key: string, owner?: string): Admission {
    this.wait(key, owner);
    this.asked.set(key, this.now);
    const runningNow = this.running.size;
    const all = this.computer;
    if (all.holding) return { go: false, why: `Waiting: ${this.deps.name} is short of ${RESOURCE_WORDS[all.holding]}`, limit: all.limit, running: runningNow };
    if (runningNow >= all.limit) return { go: false, why: `Waiting: ${this.deps.name} runs ${all.limit} at once now`, limit: all.limit, running: runningNow };
    const full = this.endpointFull(key);
    if (full) return { go: false, why: `Waiting: the local model is at its speed limit (${full.limit} running)`, limit: full.limit, running: full.on };
    // Among those that could start now and still ask (a conversation that stopped asking left the line).
    const now = this.now;
    const candidates = [...this.waiting.values()].filter((w) => w.key === key || (now - (this.asked.get(w.key) ?? 0) <= ASKED_MS && !this.endpointFull(w.key)));
    const first = nextUp(candidates, this.runningBy());
    if (first !== key) return { go: false, why: 'Waiting: others waited longer, or run less now', limit: all.limit, running: runningNow };
    return { go: true };
  }

  /** It starts: out of line, holding a slot until the returned function is called. */
  start(key: string): () => void {
    const w = this.waiting.get(key);
    this.waiting.delete(key);
    const endpoint = this.deps.endpointOf?.(key)?.url;
    this.asked.delete(key);
    const slot = `${++this.slots}`;
    this.running.set(slot, { owner: w?.owner ?? this.deps.ownerOf?.(key) ?? key, ...(endpoint ? { endpoint } : {}) });
    this.save();
    return () => void this.running.delete(slot);
  }

  // ---- readings

  /** One reading of the machine: the computer's gate moves by the rule. */
  observe(port: PressurePort | { readonly read: () => ReturnType<PressurePort['read']> }): void {
    const reading = port.read();
    this.window.push(judge(reading));
    if (this.window.length > WINDOW) this.window.shift();
    const busy = this.running.size >= this.computer.limit && this.waiting.size > 0;
    const was = this.computer;
    this.computer = stepGate(this.computer, this.window, reading.at, busy);
    if (was.limit !== this.computer.limit) this.save();
  }

  /** A model server's speed now, measured from the runs on it. */
  sample(url: string, sample: EndpointSample, parallel = true): void {
    const list = [...(this.samples.get(url) ?? []), sample].slice(-SAMPLES);
    this.samples.set(url, list);
    const was = this.endpointGate(url, parallel);
    const next = stepEndpoint(was, list, sample.at);
    this.endpoints.set(url, next);
    if (was.limit !== next.limit) this.save();
  }

  /** Reads the machine every `everyMs` until stopped. */
  watch(port: PressurePort, everyMs = 5_000): void {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.observe(port), everyMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  // ---- admins

  /** Auto (both undefined), a pinned number, or a ceiling Auto may not pass. */
  setLimits(gate: { readonly pinned?: number; readonly ceiling?: number }, endpoint?: string): void {
    const set = <G extends Gate>(g: G): G => {
      const { pinned: _p, ceiling: _c, ...rest } = g;
      const limit = gate.pinned ?? Math.min(g.limit, gate.ceiling ?? g.limit);
      return { ...rest, ...gate, limit } as G;
    };
    if (endpoint) this.endpoints.set(endpoint, set(this.endpointGate(endpoint, true)));
    else this.computer = set(this.computer);
    this.save();
  }

  // ---- what screens read

  gates(): { readonly computer: Gate; readonly endpoints: Readonly<Record<string, EndpointGate>> } {
    return { computer: this.computer, endpoints: Object.fromEntries(this.endpoints) };
  }

  /** Who waits, in the order they'll go. */
  line(): Waiter[] {
    const runningBy = this.runningBy();
    const left = [...this.waiting.values()];
    const out: Waiter[] = [];
    while (left.length) {
      const key = nextUp(left, runningBy)!;
      const w = left.splice(left.findIndex((x) => x.key === key), 1)[0]!;
      out.push(w);
      runningBy[w.owner] = (runningBy[w.owner] ?? 0) + 1;
    }
    return out;
  }

  // ---- inside

  /** The model server a conversation runs on, when it has no room now. */
  private endpointFull(key: string): { readonly limit: number; readonly on: number } | undefined {
    const endpoint = this.deps.endpointOf?.(key);
    if (!endpoint) return undefined;
    const g = this.endpointGate(endpoint.url, endpoint.parallel);
    const on = [...this.running.values()].filter((r) => r.endpoint === endpoint.url).length;
    return on >= g.limit ? { limit: g.limit, on } : undefined;
  }

  private runningBy(): Record<string, number> {
    const by: Record<string, number> = {};
    for (const r of this.running.values()) by[r.owner] = (by[r.owner] ?? 0) + 1;
    return by;
  }

  private endpointGate(url: string, parallel: boolean): EndpointGate {
    const had = this.endpoints.get(url);
    if (had) return had;
    const g = newEndpointGate(parallel, this.now);
    this.endpoints.set(url, g);
    return g;
  }

  private get file(): string | undefined {
    return this.deps.dir && path.join(this.deps.dir, 'queue.json');
  }

  private read(): z.infer<typeof QueueFile> | undefined {
    if (!this.file) return undefined;
    try {
      const parsed = QueueFile.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  private save(): void {
    if (!this.file) return;
    const strip = ({ holding: _h, ...g }: Gate): Omit<Gate, 'holding'> => g;
    const body = { waiting: [...this.before.values(), ...this.waiting.values()], computer: strip(this.computer), endpoints: Object.fromEntries([...this.endpoints].map(([u, g]) => [u, strip(g)])) };
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(body)}\n`, { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // Kept in memory: the next change writes it again.
    }
  }
}
