import { createHash } from 'node:crypto';
import { setImmediate as breathe } from 'node:timers/promises';
import type { LearnedGraph } from '../external/adapters/semantic-search.js';
import type { CatalogEntry } from './catalog.js';
import { ASK_KINDS, type AskKind, type ComparedMethod, type Comparison } from '../shared/capability-compare.js';
import { type Ask, AskReader } from './domain/ask.js';
import { ADAPTIVE, type AskResult, comparisonOf, type MethodResult, ranksOf } from './domain/compare.js';
import type { CleanWords } from './domain/clean-words.js';
import { alwaysVisible } from './domain/visible.js';
import type { AskLog } from './ports/ask-log.js';
import type { CapabilityRanker, CatalogRanking } from './ranker.js';

/**
 * The silent comparison: after your agents used a capability, each ranking method is asked for it
 * with the words that led there, and where it came is kept. It only listens. A run hands over its
 * words and calls and goes on, ranking happens later on its own, and nothing an agent sees changes.
 * Only while the experiment is on: turning it off forgets the words, the results and what was learned.
 */

/** What can be ranked for a project, as the comparison needs it (catalog.ts RunCatalog). */
export interface ComparedCatalog {
  entries(): readonly CatalogEntry[];
  /** The entries a used capability stands for. */
  idsOf(capability: string): readonly string[];
  /** Servers whose tools aren't there, as they don't connect: without them the rest would look easier to find. */
  readonly missing?: readonly string[];
}

export interface ComparisonDeps {
  /** The experiment is on now. */
  readonly on: () => boolean;
  readonly log: AskLog;
  readonly ranker: CapabilityRanker;
  readonly catalog: (project: string | undefined) => Promise<ComparedCatalog | undefined>;
  /** The asks of your past conversations, since the last time. */
  readonly past: { read(keep: (ask: Ask) => void, goOn: () => boolean): Promise<void>; forget(): void };
  /** The decision model the owner picked, if any. */
  readonly decision?: () => string | undefined;
  /** Takes out of a message what no file may keep. */
  readonly clean?: CleanWords;
  readonly now?: () => number;
  readonly quietMs?: number;
}

export interface AskRun {
  readonly id: string;
  readonly runtime: string;
  readonly project?: string;
}

/** A turn is compared once it has been quiet for this long. */
const QUIET_MS = 60_000;
/** Runs whose words are remembered for the calls to come. */
const RUNS_MAX = 50;
/** A decision model this many times too late in a row hangs: the rest waits for the next pass. */
const LATE_MAX = 2;

interface Row {
  readonly ask: Ask;
  readonly ranking: CatalogRanking;
  /** Each comparable call with the entries it stands for. */
  readonly used: ReadonlyArray<{ readonly call: string; readonly ids: readonly string[] }>;
  readonly candidates: number;
}

export class SilentComparison {
  private readonly runs = new Map<string, AskReader>();
  private readonly lastUse = new Map<string, number>();
  /** What was learned for each kind, and from which asks, in order. */
  private readonly learned = new Map<AskKind, { readonly graph: LearnedGraph; readonly from: string[] }>();
  private active = false;
  /** Goes up when it's turned off: work under way ends without keeping anything. */
  private turn = 0;
  private model?: string;
  private going?: Promise<void>;
  private again = false;
  private timer?: ReturnType<typeof setTimeout>;
  /** Servers that the last pass missed. */
  private missing: readonly string[] = [];

  constructor(private readonly deps: ComparisonDeps) {}

  /** Call on each change of the settings, and once at the start. */
  follow(): void {
    const on = this.deps.on();
    const model = this.deps.decision?.();
    if (on && (model !== this.model || !this.active)) {
      this.model = model;
      this.deps.log.keepDecisionsOf(model);
      this.soon();
    }
    if (on === this.active) {
      // Off since before this start: nothing may be left of an earlier time.
      if (!on && this.turn === 0) this.forget();
      return;
    }
    this.active = on;
    if (on) this.later(0);
    else this.forget();
  }

  /** A message came into a run of yours: your words, or none when they aren't yours. */
  said(run: AskRun, words: string | undefined, at = this.now()): void {
    if (!this.active) return;
    const reader = this.runs.get(run.id) ?? new AskReader({ runtime: run.runtime, ...(run.project ? { project: run.project } : {}) }, this.deps.clean);
    this.runs.delete(run.id);
    this.runs.set(run.id, reader);
    for (const old of this.runs.keys()) if (this.runs.size > RUNS_MAX) this.runs.delete(old);
    reader.take({ type: 'said', at, ...(words === undefined ? {} : { words }) });
  }

  /** It used a capability. */
  used(run: AskRun, call: string, capability: string): void {
    if (!this.active) return;
    for (const ask of this.runs.get(run.id)?.take({ type: 'use', call, capability }) ?? []) {
      if (!this.deps.log.put(ask)) continue;
      this.lastUse.set(ask.id, this.now());
      this.later(this.quiet);
    }
  }

  /** Something got ready that a pass before this had to do without: compare again. */
  soon(): void {
    if (!this.active) return;
    if (this.going) this.again = true;
    else this.later(0);
  }

  /** Read what's new in past conversations and compare it. While one is going, that one. Never throws. */
  run(): Promise<void> {
    if (!this.active) return Promise.resolve();
    const turn = this.turn;
    const goOn = (): boolean => this.active && this.turn === turn;
    this.going ??= this.compareAll(goOn)
      .catch(() => undefined)
      .finally(() => {
        this.going = undefined;
        const again = this.again || this.turn !== turn;
        this.again = false;
        // Something got ready meanwhile, or it was turned off and on.
        if (this.active && again) this.later(0);
      });
    return this.going;
  }

  /** It reads or ranks now. */
  get busy(): boolean {
    return this.going !== undefined;
  }

  view(): Comparison {
    return { ...comparisonOf(this.active ? this.deps.log.all() : [], (id) => this.deps.log.resultOf(id)), ...(this.active && this.missing.length ? { missing: this.missing } : {}) };
  }

  /** Beluga is going away: what was kept stays for the next start. */
  close(): void {
    this.active = false;
    this.turn++;
    clearTimeout(this.timer);
    this.deps.log.flush();
  }

  private forget(): void {
    this.turn++;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.runs.clear();
    this.lastUse.clear();
    this.learned.clear();
    this.missing = [];
    this.deps.past.forget();
    this.deps.log.clear();
  }

  private async compareAll(goOn: () => boolean): Promise<void> {
    const { log } = this.deps;
    await this.deps.past.read((ask) => void (goOn() && log.put(ask)), goOn);
    const rows = await this.rows(goOn);
    // The words first: they need nothing, so there are numbers while ranking by meaning gets ready.
    for (const row of rows) if (!(await this.rank(row, 'bm25', goOn))) return;
    log.flush();
    for (const ranking of new Set(rows.map((r) => r.ranking))) await ranking.settled();
    for (const row of rows) for (const method of ['semantic', 'hybrid'] as const) if (!(await this.rank(row, method, goOn))) return;
    let late = 0;
    for (const row of rows) {
      if (!this.lacks(row, 'decision')) continue;
      const answer = await this.decide(row, goOn);
      late = answer === 'late' ? late + 1 : 0;
      // Its server stopped or hangs: the rest waits for the next time, not each for its own time limit.
      if (answer === 'none' || late === LATE_MAX) break;
    }
    // Without the asks of a project that waits for its servers, the others would learn less: not now.
    if (!this.missing.length) for (const kind of ASK_KINDS) await this.rankLearning(kind, rows.filter((r) => r.ask.kind === kind), goOn);
    if (goOn()) log.flush();
  }

  /** The asks that can be compared now, in time order: quiet, with a used capability that is in the catalog. */
  private async rows(goOn: () => boolean): Promise<Row[]> {
    const catalogs = new Map<string | undefined, { readonly catalog: ComparedCatalog; readonly ranking: CatalogRanking; readonly candidates: number } | undefined>();
    const rows: Row[] = [];
    const missing = new Set<string>();
    for (const ask of this.deps.log.all()) {
      const last = this.lastUse.get(ask.id);
      if (last !== undefined && this.now() - last < this.quiet) {
        this.later(this.quiet);
        continue;
      }
      this.lastUse.delete(ask.id);
      if (!catalogs.has(ask.project)) {
        const catalog = await this.deps.catalog(ask.project).catch(() => undefined);
        if (!goOn()) return [];
        for (const name of catalog?.missing ?? []) missing.add(name);
        const entries = catalog?.missing?.length ? [] : catalog?.entries().filter((e) => !alwaysVisible(e.id)) ?? [];
        catalogs.set(ask.project, catalog && entries.length ? { catalog, ranking: this.deps.ranker.over(entries), candidates: entries.length } : undefined);
      }
      const here = catalogs.get(ask.project);
      if (!here) continue;
      const used = ask.calls.flatMap(({ call, capability }) => {
        const ids = here.catalog.idsOf(capability);
        return ids.length ? [{ call, ids }] : [];
      });
      // What it used is gone from the catalog: its old numbers say nothing of a search now.
      if (!used.length) this.deps.log.settle(ask.id, undefined);
      if (used.length) rows.push({ ask, used, ranking: here.ranking, candidates: here.candidates });
    }
    this.missing = [...missing].sort();
    return rows;
  }

  /** One method on one ask, unless it's known. False: stop. */
  private async rank(row: Row, method: 'bm25' | 'semantic' | 'hybrid', goOn: () => boolean): Promise<boolean> {
    if (!goOn()) return false;
    if (!this.lacks(row, method)) return true;
    await breathe();
    const started = performance.now();
    const ranked = await row.ranking.rank(row.ask.query, method);
    // BM25 stood in for a method that isn't ready: that says nothing about the method.
    if (goOn() && ranked.by === method) this.keep(row, method, ranked.ids, performance.now() - started);
    return goOn();
  }

  /**
   * The decision model on one ask, after the method it starts from. One it refuses or is too late for keeps
   * that method's order, as in a real search, and counts with it. `none`: it can't answer anything now.
   */
  private async decide(row: Row, goOn: () => boolean): Promise<'kept' | 'late' | 'none'> {
    const model = this.model;
    if (!goOn() || model === undefined) return 'none';
    await breathe();
    const started = performance.now();
    const ranked = await row.ranking.rank(row.ask.query, 'decision');
    const why = ranked.fellBack?.model === model ? ranked.fellBack.why : undefined;
    if (!goOn() || this.model !== model || (!why && (ranked.by !== 'decision' || ranked.model !== model))) return 'none';
    this.keep(row, 'decision', ranked.ids, performance.now() - started, { model, ...(why ? { fallback: why } : {}) });
    return why === 'late' ? 'late' : 'kept';
  }

  /**
   * The methods that learn, walking through time: each ask is ranked with what the ones before it
   * taught, and only then taught itself. An ask that turns up late, or goes, makes every later one be
   * ranked again, so the same asks give the same numbers in whatever order they were read.
   */
  private async rankLearning(kind: AskKind, rows: readonly Row[], goOn: () => boolean): Promise<void> {
    const methods = Object.keys(ADAPTIVE) as Array<'semantic-adaptive' | 'hybrid-adaptive'>;
    const asks = new Set(this.deps.log.all().map((a) => a.id));
    const follows = (row: Row, m: ComparedMethod, before: Row | undefined): boolean => {
      const after = this.known(row)?.methods[m]?.after;
      // The oldest one learned from those that are no longer kept: they went for their age, and it stays.
      return before ? after === lessonOf(before) : !after || !asks.has(after.split(' ')[0]!);
    };
    const first = rows.findIndex((row, i) => methods.some((m) => this.lacks(row, m) || !follows(row, m, rows[i - 1])));
    if (first < 0 || !goOn()) return;
    let learned = this.learned.get(kind);
    if (!learned || learned.from.length !== first || learned.from.some((key, i) => key !== keyOf(rows[i]!))) {
      const graph = this.deps.ranker.newGraph();
      if (!graph) return;
      learned = { graph, from: [] };
      this.learned.set(kind, learned);
    }
    const engines = new Map<CatalogRanking, Awaited<ReturnType<CatalogRanking['learning']>>>();
    for (const row of rows.slice(learned.from.length)) {
      if (!engines.has(row.ranking)) engines.set(row.ranking, await row.ranking.learning(learned.graph));
      const engine = engines.get(row.ranking);
      if (!engine || !goOn()) return;
      const again = learned.from.length >= first;
      for (const method of methods) {
        await breathe();
        const started = performance.now();
        const ids = await engine.rank(row.ask.query, ADAPTIVE[method] as 'semantic' | 'hybrid');
        if (!goOn()) return;
        const before = rows[learned.from.length - 1];
        if (again) this.keep(row, method, ids, performance.now() - started, before ? { after: lessonOf(before) } : {});
      }
      engine.learn(row.ask.query, row.used.flatMap((u) => u.ids));
      learned.from.push(keyOf(row));
    }
  }

  private lacks(row: Row, method: ComparedMethod): boolean {
    const result = this.known(row);
    return !result?.methods[method];
  }

  /** What's kept for this ask, unless the catalog changed or a call can be compared now that couldn't then. */
  private known(row: Row): AskResult | undefined {
    const result = this.deps.log.resultOf(row.ask.id);
    return result && result.catalog === row.ranking.key && row.used.every((u) => result.compared.includes(u.call)) ? result : undefined;
  }

  private keep(row: Row, method: ComparedMethod, ids: readonly string[], ms: number, more: Pick<MethodResult, 'model' | 'fallback' | 'after'> = {}): void {
    const had = this.known(row);
    const compared = had?.compared ?? row.used.map((u) => u.call);
    const { ranks, above } = ranksOf(ids, compared.map((call) => row.used.find((u) => u.call === call)?.ids ?? []));
    const result: MethodResult = { ranks, above, ms: Math.round(ms * 10) / 10, ...more };
    this.deps.log.settle(row.ask.id, { compared, candidates: row.candidates, catalog: row.ranking.key, methods: { ...had?.methods, [method]: result } });
  }

  private later(ms: number): void {
    if (this.timer && ms > 0) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.run();
    }, ms);
    this.timer.unref?.();
  }

  private get quiet(): number {
    return this.deps.quietMs ?? QUIET_MS;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

/** An ask with the calls it taught: another call makes it another lesson. */
const keyOf = (row: Row): string => `${row.ask.id}:${row.ranking.key}:${row.used.map((u) => u.ids.join('+')).join(',')}`;
/** That lesson, short enough to keep beside what learned from it. */
const lessonOf = (row: Row): string => `${row.ask.id} ${createHash('sha256').update(keyOf(row)).digest('hex').slice(0, 12)}`;
