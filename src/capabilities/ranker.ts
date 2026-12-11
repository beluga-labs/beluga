import { createHash } from 'node:crypto';
import type { LearnedGraph, LearningEngine, MeaningEngine, SemanticIndex } from '../external/adapters/semantic-search.js';
import { bm25Ranking, type ToolRanking } from '../external/domain/tool-search.js';
import type { CatalogEntry } from './catalog.js';
import { DecisionLate, type DecisionModel, DecisionRefused } from './ports/decision-model.js';
import { rankedText } from './domain/ranked-text.js';

/**
 * Ranks a catalog's tools and skills for a request, with each method behind one interface.
 * BM25 is plain code and always there. The two that rank by meaning need the copy of Ratel that is
 * fetched on demand (external/adapters/semantic-fetch.ts). Whatever is missing, still getting ready
 * or broken, BM25 ranks instead, at once, and a failure is said one time.
 * `decision` gives the best of `hybrid` to a decision model on this computer, when the owner picked
 * one. Without its answer in time, the order of `hybrid` stays.
 */

export const RANK_METHODS = ['bm25', 'semantic', 'hybrid', 'decision'] as const;
export type RankMethod = (typeof RANK_METHODS)[number];

export interface Ranked {
  /** Entry ids, best first. */
  readonly ids: readonly string[];
  /** The method that ranked them: `bm25` when the one asked for couldn't. */
  readonly by: RankMethod;
  /** The decision model that had the last word. */
  readonly model?: string;
  /** The decision model had no answer for this request, so the first method's order stayed. */
  readonly fellBack?: { readonly model: string; readonly why: 'refused' | 'late' };
}

export interface CatalogRanking {
  /** The same for the same catalog: another one gives other places. */
  readonly key: string;
  rank(query: string, method: RankMethod): Promise<Ranked>;
  /** Ends once ranking by meaning works for this catalog, or won't: only for work that has time. */
  settled(): Promise<void>;
  /** The same catalog, ranked also by what was used before; undefined while ranking by meaning isn't ready. */
  learning(graph: LearnedGraph): Promise<LearningEngine | undefined>;
}

export interface RankerDeps {
  /** Ratel, once it's on and ready. */
  readonly semantic: () => SemanticIndex | undefined;
  /** Ranking by meaning failed here. Told once for each copy of Ratel. */
  readonly failed: (error: string) => void;
  /** The decision model the owner picked, if any. */
  readonly decision?: () => DecisionModel | undefined;
}

/** How many of the first method's best the decision model puts in order. */
const DECIDED = 20;
/** Catalogs kept ready: one for each project you work in, give or take. */
const KEPT = 4;

export class CapabilityRanker {
  private readonly kept = new Map<string, CatalogRanking>();
  private readonly broken = new WeakSet<SemanticIndex>();

  constructor(private readonly deps: RankerDeps) {}

  /** Nothing learned yet; undefined while ranking by meaning isn't ready. */
  newGraph(): LearnedGraph | undefined {
    return this.deps.semantic()?.graph?.();
  }

  over(entries: readonly CatalogEntry[]): CatalogRanking {
    const docs = entries.map(rankedText);
    const key = createHash('sha256').update(JSON.stringify(docs)).digest('hex');
    const found = this.kept.get(key) ?? this.make(docs, key);
    // The last one asked for goes last.
    this.kept.delete(key);
    this.kept.set(key, found);
    for (const old of this.kept.keys()) if (this.kept.size > KEPT) this.kept.delete(old);
    return found;
  }

  private make(docs: ReadonlyArray<ReturnType<typeof rankedText>>, key: string): CatalogRanking {
    let words: ToolRanking | undefined;
    let opened: { readonly index: SemanticIndex; readonly opening: Promise<void>; engine?: MeaningEngine } | undefined;
    /** Embeds what's new, in the background. Again when Ratel was turned off and on. */
    const open = (): typeof opened => {
      const index = this.deps.semantic();
      if (!index || this.broken.has(index)) return undefined;
      if (opened?.index !== index) {
        const opening = index.over(docs).then(
          (engine) => {
            mine.engine = engine;
          },
          (err: unknown) => this.fail(index, err),
        );
        const mine: NonNullable<typeof opened> = { index, opening };
        opened = mine;
      }
      return opened;
    };
    const texts = new Map(docs.map((d) => [d.id, `${d.name} ${d.description}`]));
    const rank = async (query: string, method: Exclude<RankMethod, 'decision'>): Promise<Ranked> => {
      const now = method === 'bm25' ? undefined : open();
      if (now?.engine && method !== 'bm25') {
        try {
          return { ids: await now.engine.rank(query, method), by: method };
        } catch (err) {
          this.fail(now.index, err);
        }
      }
      return { ids: (words ??= bm25Ranking(docs))(query), by: 'bm25' };
    };
    const decide = async (query: string): Promise<Ranked> => {
      const first = await rank(query, 'hybrid');
      const model = this.deps.decision?.();
      // It only orders what a good first method found: after BM25 it did worse (BLG-5).
      if (!model || first.by !== 'hybrid') return first;
      const best = first.ids.slice(0, DECIDED);
      try {
        const ids = await model.order(query, best.map((id) => ({ id, text: texts.get(id) ?? id })));
        return { ids: [...ids, ...first.ids.slice(DECIDED)], by: 'decision', model: model.id };
      } catch (err) {
        const why = err instanceof DecisionRefused ? 'refused' : err instanceof DecisionLate ? 'late' : undefined;
        return why ? { ...first, fellBack: { model: model.id, why } } : first;
      }
    };
    return {
      key,
      rank: (query, method) => (method === 'decision' ? decide(query) : rank(query, method)),
      settled: async () => open()?.opening,
      learning: async (graph) => {
        const now = open();
        try {
          return await now?.engine?.learning?.(graph);
        } catch (err) {
          this.fail(now!.index, err);
          return undefined;
        }
      },
    };
  }

  private fail(index: SemanticIndex, err: unknown): void {
    // Turned off meanwhile: no failure.
    if (this.broken.has(index) || this.deps.semantic() !== index) return;
    this.broken.add(index);
    this.deps.failed(err instanceof Error ? err.message : String(err));
  }
}
