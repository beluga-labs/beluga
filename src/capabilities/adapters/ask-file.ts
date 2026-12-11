import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ASK_KINDS } from '../../shared/capability-compare.js';
import { type Ask, type AskedCall, byTime, callsOf } from '../domain/ask.js';
import type { AskResult } from '../domain/compare.js';
import type { AskLog } from '../ports/ask-log.js';

/**
 * ~/.beluga/capability-asks.json: the words that led to calls and what each ranking method made of
 * them, in one file only you can read. It's there only while the experiment is on, secrets are taken
 * out before anything gets here, and nothing is kept longer than 30 days. No agent may read it
 * (core/shares.ts, agent/policy.ts), and nothing sends it.
 */
export const ASK_FILE = 'capability-asks.json';
export const ASKS_DAYS = 30;
/** The last ones of each kind. */
const ASKS_MAX = 1_000;
const FLUSH_MS = 2_000;

const Result = z.object({ ranks: z.array(z.number().int().min(0)), above: z.array(z.string()), ms: z.number().min(0), model: z.string().optional(), fallback: z.enum(['refused', 'late']).optional(), after: z.string().optional() });
const Kept = z.object({
  id: z.string(),
  kind: z.enum(ASK_KINDS),
  at: z.number(),
  query: z.string(),
  runtime: z.string(),
  project: z.string().optional(),
  calls: z.array(z.object({ call: z.string(), capability: z.string(), also: z.array(z.string()).optional() })),
  result: z.object({ compared: z.array(z.string()), candidates: z.number(), catalog: z.string(), methods: z.record(z.string(), Result) }).optional(),
});
/** 2: only words you typed. 3: more kinds of secrets are taken out, and results say their catalog. An older file is deleted, and your conversations are read again. */
const VERSION = 3;
const File = z.object({ v: z.literal(VERSION), asks: z.array(Kept) });

export class AskFile implements AskLog {
  private asks = new Map<string, { ask: Ask; result?: AskResult }>();
  /** The ask each call counts for: a call read twice (as it ran, and from its transcript) counts once for each kind. */
  private readonly owner = new Map<string, string>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly opts: { readonly file: string | null; readonly now?: () => number }) {
    if (opts.file !== null) dropHalfWritten(opts.file);
    for (const { result, ...ask } of read(opts.file)) {
      this.asks.set(ask.id, { ask, ...(result ? { result: result as AskResult } : {}) });
      for (const c of ask.calls) for (const id of callsOf(c)) this.owner.set(`${ask.kind}:${id}`, ask.id);
    }
  }

  put(ask: Ask): boolean {
    if (ask.at < this.since()) return false;
    const had = this.asks.get(ask.id);
    let calls = had?.ask.calls ?? [];
    let [fresh, more] = [false, false];
    for (const c of ask.calls) {
      const ids = callsOf(c).filter((id) => !this.owner.has(`${ask.kind}:${id}`));
      if (!ids.length) continue;
      const owner = callsOf(c).flatMap((id) => this.owner.get(`${ask.kind}:${id}`) ?? [])[0] ?? ask.id;
      for (const id of ids) this.owner.set(`${ask.kind}:${id}`, owner);
      more = true;
      if (owner !== ask.id) {
        // Read another way (as it ran, and from its transcript), the same words have this call's twin already.
        const kept = this.asks.get(owner)!;
        kept.ask = { ...kept.ask, calls: withCalls(kept.ask.calls, c.capability, ids) };
        continue;
      }
      fresh ||= !calls.some((h) => h.capability === c.capability);
      calls = withCalls(calls, c.capability, ids);
    }
    if (!more) return false;
    // Another capability makes the results too short; another call of one it has changes none.
    if (calls.length) this.asks.set(ask.id, { ask: { ...(had?.ask ?? ask), calls }, ...(had?.result && !fresh ? { result: had.result } : {}) });
    this.later();
    return true;
  }

  all(): readonly Ask[] {
    this.prune();
    return [...this.asks.values()].map((k) => k.ask).sort(byTime);
  }

  resultOf(id: string): AskResult | undefined {
    return this.asks.get(id)?.result;
  }

  settle(id: string, result: AskResult | undefined): void {
    const kept = this.asks.get(id);
    if (!kept || kept.result === result) return;
    if (result) kept.result = result;
    else delete kept.result;
    this.later();
  }

  keepDecisionsOf(model: string | undefined): void {
    for (const kept of this.asks.values()) {
      if (!kept.result) continue;
      const { decision, ...methods } = kept.result.methods;
      if (decision === undefined || decision.model === model) continue;
      kept.result = { ...kept.result, methods };
      this.later();
    }
  }

  flush(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    const { file } = this.opts;
    if (file === null) return;
    this.prune();
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(tmp, JSON.stringify({ v: VERSION, asks: [...this.asks.values()].map(({ ask, result }) => ({ ...ask, ...(result ? { result } : {}) })) }), { mode: 0o600 });
      renameSync(tmp, file);
    } catch {
      // A full disk: kept in memory, written with the next change. What was written has the same words.
      rmSync(tmp, { force: true });
    }
  }

  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.asks.clear();
    this.owner.clear();
    if (this.opts.file === null) return;
    rmSync(this.opts.file, { force: true });
    dropHalfWritten(this.opts.file);
  }

  private since(): number {
    return (this.opts.now ?? Date.now)() - ASKS_DAYS * 86_400_000;
  }

  private prune(): void {
    const since = this.since();
    for (const kind of ASK_KINDS) {
      const of = [...this.asks.values()].filter((k) => k.ask.kind === kind).sort((a, b) => byTime(b.ask, a.ask));
      for (const { ask } of [...of.slice(ASKS_MAX), ...of.slice(0, ASKS_MAX).filter((k) => k.ask.at < since)]) {
        this.asks.delete(ask.id);
        for (const c of ask.calls) for (const id of callsOf(c)) this.owner.delete(`${kind}:${id}`);
        this.later();
      }
    }
  }

  private later(): void {
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
    this.timer.unref?.();
  }
}

function withCalls(calls: readonly AskedCall[], capability: string, ids: readonly string[]): readonly AskedCall[] {
  const had = calls.find((c) => c.capability === capability);
  const [call, ...also] = ids;
  if (!had) return [...calls, { call: call!, capability, ...(also.length ? { also } : {}) }];
  return calls.map((c) => (c === had ? { ...c, also: [...(c.also ?? []), ...ids] } : c));
}

/** What a Beluga that was stopped while it wrote left behind: it holds the same words. */
function dropHalfWritten(file: string): void {
  try {
    for (const name of readdirSync(path.dirname(file))) if (name.startsWith(`${path.basename(file)}.`) && name.endsWith('.tmp')) rmSync(path.join(path.dirname(file), name), { force: true });
  } catch {
    // No folder yet.
  }
}

function read(file: string | null): z.infer<typeof Kept>[] {
  if (file === null) return [];
  try {
    const parsed = File.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (parsed.success) return parsed.data.asks;
  } catch {
    // None yet, or cut off.
  }
  rmSync(file, { force: true });
  return [];
}
