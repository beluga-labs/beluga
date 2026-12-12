import type { LearnedGraph, SemanticIndex } from '../external/adapters/semantic-search.js';
import { AskFile } from './adapters/ask-file.js';
import { type Ask, AskReader } from './domain/ask.js';
import type { ComparedCatalog, ComparisonDeps } from './comparison.js';
import { SilentComparison } from './comparison.js';
import type { DecisionModel } from './ports/decision-model.js';
import { CapabilityRanker } from './ranker.js';

/**
 * The comparison of the demo (screenshots, e2e): made-up messages and calls on its made-up servers, the
 * same every run. Nothing of yours is read and nothing is fetched: in place of the model that reads
 * meaning, names that share letters are close. The rest is the real thing.
 */

const DAY = 86_400_000;
/** [your message, what the agent used], once a day for each of the last days. */
const MESSAGES: ReadonlyArray<readonly [string, ...string[]]> = [
  ['which linear issues are still open for the checkout', 'mcp:linear/list_issues'],
  ['look up the docs of the query client before you change it', 'mcp:context7/resolve_library_id', 'mcp:context7/query_docs'],
  ['did ana answer my mail about the invoice', 'mcp:Gmail/search_threads', 'mcp:Gmail/get_thread'],
  ['search the code for who else calls this', 'mcp:github/search_code'],
  ['open an issue for it so we don’t forget', 'mcp:github/create_issue'],
  ['get rid of the watcher that checks the site', 'beluga:beluga_sentinel/sentinel_remove'],
  ['write ana that it ships on friday', 'mcp:Gmail/create_draft'],
  ['why did the deploy fail last night', 'mcp:sentry/list_errors'],
];
const DAYS = 6;
/** What an agent searched its tools with. */
const SEARCHES: ReadonlyArray<readonly [string, string]> = [
  ['linear list issues', 'mcp:linear/list_issues'],
  ['gmail search threads', 'mcp:Gmail/search_threads'],
  ['remove sentinel', 'beluga:beluga_sentinel/sentinel_remove'],
];

/** Enough of them, and each found: the comparison is past its bar, and Beluga proposes the switch. */
const READY_DAYS = 14;
const READY: typeof MESSAGES = [
  ['linear list issues', 'mcp:linear/list_issues'],
  ['linear get issue', 'mcp:linear/get_issue'],
  ['context7 query docs', 'mcp:context7/query_docs'],
  ['gmail search threads', 'mcp:Gmail/search_threads'],
  ['gmail create draft', 'mcp:Gmail/create_draft'],
  ['github search code', 'mcp:github/search_code'],
  ['github create issue', 'mcp:github/create_issue'],
  ['sentinel remove', 'beluga:beluga_sentinel/sentinel_remove'],
];

function demoAsks(now: number, ready: boolean): Ask[] {
  const asks: Ask[] = [];
  for (let day = ready ? READY_DAYS : DAYS; day > 0; day--) {
    for (const [i, [words, ...used]] of (ready ? READY : MESSAGES).entries()) {
      const at = now - day * DAY + i * 600_000;
      const reader = new AskReader({ runtime: i % 3 ? 'claude' : 'codex', project: '/demo/bob-api' });
      reader.take({ type: 'said', at, words });
      const last = used.map((capability, n) => reader.take({ type: 'use', call: `demo-${day}-${i}-${n}`, capability })).at(-1);
      asks.push(...(last ?? []));
    }
  }
  for (const [i, [words, capability]] of SEARCHES.entries()) {
    const reader = new AskReader({ runtime: 'claude', project: '/demo/bob-api' });
    reader.take({ type: 'search', call: `s${i}`, at: now - DAY + i, words });
    reader.take({ type: 'found', call: `s${i}`, capabilities: [capability] });
    asks.push(...reader.take({ type: 'use', call: `demo-s${i}`, capability }));
  }
  return asks;
}

export function demoComparison(deps: Pick<ComparisonDeps, 'on'> & { readonly catalog: () => Promise<ComparedCatalog | undefined>; readonly decision: () => DecisionModel | undefined; readonly ready: () => boolean }): SilentComparison {
  const now = Date.now();
  return new SilentComparison({
    on: deps.on,
    log: new AskFile({ file: null }),
    ranker: new CapabilityRanker({ semantic: () => BY_LETTERS, failed: () => undefined, decision: deps.decision }),
    decision: () => deps.decision()?.id,
    catalog: deps.catalog,
    past: { read: async (keep) => demoAsks(now, deps.ready()).forEach(keep), forget: () => undefined },
  });
}

const threes = (text: string): Set<string> => {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  return new Set(Array.from({ length: Math.max(0, t.length - 2) }, (_, i) => t.slice(i, i + 3)));
};

interface Lessons {
  readonly used: Map<string, readonly string[]>;
}
const BY_LETTERS: SemanticIndex = {
  graph: () => ({ used: new Map() }) satisfies Lessons as LearnedGraph,
  over: async (docs) => {
    const parts = docs.map((d) => ({ id: d.id ?? d.name, of: threes(`${d.name} ${d.description.slice(0, 120)}`) }));
    const rank = async (query: string): Promise<string[]> => {
      const q = threes(query);
      const near = (p: Set<string>): number => [...q].filter((t) => p.has(t)).length / Math.sqrt(p.size || 1);
      return parts.map((p) => ({ id: p.id, near: near(p.of) })).sort((a, b) => b.near - a.near || a.id.localeCompare(b.id)).map((p) => p.id);
    };
    return {
      rank,
      learning: async (graph) => {
        const { used } = graph as Lessons;
        return { rank: async (query) => [...new Set([...(used.get(query) ?? []), ...(await rank(query))])], learn: (query, ids) => void used.set(query, ids) };
      },
    };
  },
};
