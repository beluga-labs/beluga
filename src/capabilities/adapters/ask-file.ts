import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ASK_KINDS } from '../../shared/capability-compare.js';
import { type Ask, byTime } from '../domain/ask.js';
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

const Result = z.object({ ranks: z.array(z.number().int().min(0)), above: z.array(z.string()), ms: z.number().min(0), model: z.string().optional() });
const Kept = z.object({
  id: z.string(),
  kind: z.enum(ASK_KINDS),
  at: z.number(),
  query: z.string(),
  runtime: z.string(),
  project: z.string().optional(),
  calls: z.array(z.object({ call: z.string(), capability: z.string() })),
  result: z.object({ compared: z.array(z.string()), candidates: z.number(), methods: z.record(z.string(), Result), refusedBy: z.string().optional() }).optional(),
});
/** 2: only words you typed. An older file may have others': it's deleted, and your conversations are read again. */
const VERSION = 2;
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
      for (const c of ask.calls) this.owner.set(`${ask.kind}:${c.call}`, ask.id);
    }
  }

  put(ask: Ask): boolean {
    if (ask.at < this.since()) return false;
    const had = this.asks.get(ask.id);
    const fresh = ask.calls.filter((c) => !this.owner.has(`${ask.kind}:${c.call}`) && !had?.ask.calls.some((h) => h.capability === c.capability));
    if (!fresh.length) return false;
    for (const c of fresh) this.owner.set(`${ask.kind}:${c.call}`, ask.id);
    this.asks.set(ask.id, { ask: { ...(had?.ask ?? ask), calls: [...(had?.ask.calls ?? []), ...fresh] } });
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

  settle(id: string, result: AskResult): void {
    const kept = this.asks.get(id);
    if (!kept) return;
    kept.result = result;
    this.later();
  }

  keepDecisionsOf(model: string | undefined): void {
    for (const kept of this.asks.values()) {
      if (!kept.result) continue;
      const { refusedBy, ...result } = kept.result;
      const { decision, ...methods } = result.methods;
      const stale = decision !== undefined && decision.model !== model;
      const refusal = refusedBy !== undefined && refusedBy !== model;
      if (!stale && !refusal) continue;
      kept.result = { ...result, ...(stale ? { methods } : {}), ...(refusedBy && !refusal ? { refusedBy } : {}) };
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
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ v: VERSION, asks: [...this.asks.values()].map(({ ask, result }) => ({ ...ask, ...(result ? { result } : {}) })) }), { mode: 0o600 });
      renameSync(tmp, file);
    } catch {
      // A full disk: kept in memory, written with the next change.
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
        for (const c of ask.calls) this.owner.delete(`${kind}:${c.call}`);
        this.later();
      }
    }
  }

  private later(): void {
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
    this.timer.unref?.();
  }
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
