import type { SearchableTool } from '../domain/tool-search.js';
import { BGE_SMALL, type FetchOptions, type FetchProgress, loadSemantic, modelDir, type RatelCatalog, type RatelModules } from './semantic-fetch.js';
import { type EmbeddedText, embeddedText, VectorFile } from './semantic-vectors.js';
import type { SemanticRanking } from './tools/discover.js';

/**
 * Semantic tool search (Settings › Experimental): beluga_find ranks by meaning, so "delete that watcher" finds
 * sentinel_remove. Off until the person turns it on. Turned on, it fetches and checks Ratel and its model
 * (semantic-fetch.ts), then reads the tools once. Until it is ready, or when anything fails, beluga_find ranks with
 * its built-in BM25, and a failure says so once.
 */

/** Ranks by meaning, once ready. */
export interface MeaningEngine {
  /** `hybrid` adds the words a tool shares with the query. */
  rank(query: string, method?: 'semantic' | 'hybrid'): Promise<readonly string[]>;
  /** The same tools, ranked also by what was used for queries like this one. Each graph learns on its own. */
  learning?(graph: LearnedGraph): Promise<LearningEngine>;
}

/** What was learned, shared by the lists of tools it's used with. Only Ratel reads it. */
export type LearnedGraph = object;

export interface LearningEngine {
  rank(query: string, method: 'semantic' | 'hybrid'): Promise<readonly string[]>;
  /** These were used for a query that was just ranked here. */
  learn(query: string, used: readonly string[]): void;
}

export type SemanticState = 'idle' | 'preparing' | 'ready' | 'failed';

export interface SemanticStatus {
  readonly state: SemanticState;
  /** While preparing: bytes fetched of the total. */
  readonly progress?: FetchProgress;
  /** When failed: why, in words. */
  readonly error?: string;
}

/** What one feature says while its engine gets ready. */
export interface SemanticWords {
  readonly preparing: string;
  readonly ready: string;
  readonly failed: (error: string) => string;
}

export interface SemanticFeatureDeps<Engine> {
  /** Whether it is on now (the experiment in prefs). */
  readonly on: () => boolean;
  readonly toast: (text: string, level: 'info' | 'success' | 'warn' | 'error') => void;
  readonly open: (onProgress: (progress: FetchProgress) => void) => Promise<Engine>;
  readonly says: SemanticWords;
  /** Whether something was fetched: getting ready says so only when it was not, and a start with it off cleans it. */
  readonly fetched?: () => boolean;
  /** Turn off: deletes the packages, the model and the embedding file. */
  readonly remove?: () => Promise<void>;
  /** Each change of status, for the screens. */
  readonly onChange?: (status: SemanticStatus) => void;
}

export interface SemanticFeature<Engine> {
  /** The engine, when on and ready. */
  readonly engine: () => Engine | undefined;
  /** Call on each change of prefs: gets ready once it is turned on; after a failure, tries again only once turned off and on. */
  readonly follow: () => void;
  readonly status: () => SemanticStatus;
}

export interface SemanticSearchDeps extends Omit<SemanticFeatureDeps<MeaningEngine>, 'open' | 'says'> {
  readonly tools: () => readonly SearchableTool[];
  readonly open: (tools: readonly SearchableTool[], onProgress: (progress: FetchProgress) => void) => Promise<MeaningEngine>;
}

export interface SemanticSearch extends Pick<SemanticFeature<MeaningEngine>, 'follow' | 'status'> {
  /** For withDiscovery: ranks by meaning when on and ready, else undefined (beluga_find uses BM25). */
  readonly rank: SemanticRanking;
}

export function semanticSearch(deps: SemanticSearchDeps): SemanticSearch {
  const feature = semanticFeature<MeaningEngine>({
    ...deps,
    open: (onProgress) => deps.open(deps.tools(), onProgress),
    says: {
      preparing: 'Getting semantic tool search ready: a one-time download of about 139 MB, then Beluga reads its tools once. This takes a minute or two.',
      ready: 'Semantic tool search is ready: beluga_find now finds tools by what they do.',
      failed: (error) => `Semantic tool search could not get ready (${error}). beluga_find keeps using its built-in search.`,
    },
  });
  return {
    rank: async (query) => {
      feature.follow();
      return feature.engine()?.rank(query);
    },
    follow: feature.follow,
    status: feature.status,
  };
}

/** One feature that ranks by meaning: off until the person turns it on, then it gets its engine ready in the background. */
export function semanticFeature<Engine>(deps: SemanticFeatureDeps<Engine>): SemanticFeature<Engine> {
  let status: SemanticStatus = { state: 'idle' };
  let engine: Engine | undefined;
  // A turn off while preparing makes that preparation's result stale.
  let run = 0;
  let started = false;
  const set = (next: SemanticStatus): void => {
    status = next;
    deps.onChange?.(status);
  };
  const clean = (): void => {
    deps.remove?.().catch((err: unknown) => deps.toast(`The files of the search by meaning could not be deleted (${err instanceof Error ? err.message : String(err)}). Delete ~/.beluga/tool-search by hand.`, 'warn'));
  };
  const prepare = (): void => {
    const mine = ++run;
    const announce = !(deps.fetched?.() ?? false);
    set({ state: 'preparing' });
    if (announce) deps.toast(deps.says.preparing, 'info');
    deps
      .open((progress) => mine === run && set({ state: 'preparing', progress }))
      .then(
        (ready) => {
          // Turned off while it was getting ready: drop it, and what it wrote after the first delete.
          if (mine !== run) return void (deps.on() ? undefined : clean());
          engine = ready;
          set({ state: 'ready' });
          if (announce) deps.toast(deps.says.ready, 'success');
        },
        (err: unknown) => {
          if (mine !== run) return void (deps.on() ? undefined : clean());
          const error = err instanceof Error ? err.message : String(err);
          set({ state: 'failed', error });
          deps.toast(deps.says.failed(error), 'warn');
        },
      );
  };
  const follow = (): void => {
    if (!deps.on()) {
      if (status.state !== 'idle') {
        run++;
        engine = undefined;
        set({ state: 'idle' });
        clean();
      } else if (!started && deps.fetched?.()) clean();
      started = true;
      return;
    }
    started = true;
    if (status.state === 'idle') prepare();
  };
  return { engine: () => (status.state === 'ready' ? engine : undefined), follow, status: () => status };
}

/** Ratel over any list of tools, once opened: both features rank with it. */
export interface SemanticIndex {
  /** Ranks these. Only the ones never seen before are embedded. */
  over(docs: readonly SearchableTool[]): Promise<MeaningEngine>;
  /** A graph that learned nothing yet. */
  graph?(): LearnedGraph;
}

export interface OpenOptions extends Pick<FetchOptions, 'home' | 'onProgress'> {
  /** Ratel's modules: fetched, checked and loaded by default. */
  readonly load?: (opts: FetchOptions) => Promise<RatelModules>;
}

/** Ratel's catalog over these tools, for a list that stays as it is (Beluga's own). */
export async function openSemantic(tools: readonly SearchableTool[], opts: OpenOptions = {}): Promise<MeaningEngine> {
  return (await openIndex(opts)).over(tools);
}

/** Fetches, checks and loads Ratel, with bge-small from ~/.beluga. */
export async function openIndex(opts: OpenOptions = {}): Promise<SemanticIndex> {
  const ratel = await (opts.load ?? loadSemantic)({ ...(opts.home ? { home: opts.home } : {}), ...(opts.onProgress ? { onProgress: opts.onProgress } : {}) });
  const embedding = { local: modelDir(opts.home), queryPrefix: BGE_SMALL.queryPrefix };
  const vectors = new VectorFile(ratel, embedding, opts.home);
  return {
    graph: () => new ratel.IntentGraph(),
    over: async (docs) => {
      const texts = new Map<string, EmbeddedText>();
      const names = new Map<string, string[]>();
      for (const doc of docs) {
        const text = embeddedText(doc);
        texts.set(text.id, text);
        names.set(text.id, [...(names.get(text.id) ?? []), doc.id ?? doc.name]);
      }
      const all = [...texts.values()];
      const path = await vectors.with(all);
      const open = async (): Promise<RatelCatalog> => {
        const catalog = new ratel.ToolCatalog({ method: 'semantic', embedding, ...(path ? { experimentalEmbeddingArtifact: { path, onMiss: 'embed' } } : {}) });
        await catalog.register(all.map((t) => ({ ...t, execute: notHere })));
        return catalog;
      };
      const rankWith = (catalog: RatelCatalog) => async (query: string, method: 'semantic' | 'hybrid' = 'semantic') =>
        all.length ? (await catalog.searchAsync(query, all.length, 'direct', method)).flatMap((hit) => names.get(hit.toolId) ?? []) : [];
      const textOf = new Map([...names].flatMap(([text, ids]) => ids.map((id) => [id, text] as const)));
      return {
        rank: rankWith(await open()),
        learning: async (graph) => {
          const catalog = await open();
          catalog.experimentalEnableAdaptiveRanking(graph);
          return { rank: rankWith(catalog), learn: (query, used) => catalog.experimentalRecordBaselineTurn({ query, invoked: [...new Set(used.flatMap((id) => textOf.get(id) ?? []))] }) };
        },
      };
    },
  };
}

/** The catalog never runs a tool: a call goes through beluga_call's gate. */
const notHere = (): never => {
  throw new Error('A tool runs only through beluga_call.');
};
