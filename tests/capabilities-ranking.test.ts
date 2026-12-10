import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogEntry } from '../src/capabilities/catalog.js';
import { rankedText } from '../src/capabilities/domain/ranked-text.js';
import { CapabilityRanker, RANK_METHODS } from '../src/capabilities/ranker.js';
import { addonFor, fetchSemantic, type RatelModules } from '../src/external/adapters/semantic-fetch.js';
import { openIndex, semanticFeature, type SemanticIndex } from '../src/external/adapters/semantic-search.js';

const CATALOG: readonly CatalogEntry[] = [
  { id: 'mcp:linear/create_issue', kind: 'mcp', server: 'linear', name: 'create_issue', description: 'Open a new issue in a team.', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } },
  { id: 'skill:pdf', kind: 'skill', name: 'pdf', description: 'Fill, merge and split PDF files.' },
  { id: 'beluga:beluga_sentinel/sentinel_remove', kind: 'beluga', server: 'beluga_sentinel', name: 'sentinel_remove', description: 'Delete a sentinel.' },
];

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});
const home = (): string => (dir = mkdtempSync(path.join(os.tmpdir(), 'capability-ranking-')));

/** Ratel, faked: it ranks by the words of `means`, and says what it embedded and how it was asked. */
function fakeRatel(means: Readonly<Record<string, string>>) {
  const embedded: string[] = [];
  const asked: string[] = [];
  const modules: RatelModules = {
    experimentalBuildEmbeddingArtifact: async ({ output, tools }) => {
      embedded.push(...tools.map((t) => (t as { name: string }).name));
      writeFileSync(output, 'RAT1');
    },
    mergeEmbeddingArtifacts: (parts) => Buffer.concat(parts as Buffer[]),
    IntentGraph: class {},
    ToolCatalog: class {
      experimentalEnableAdaptiveRanking() {}
      experimentalRecordBaselineTurn() {}
      private tools: Array<{ id: string; name: string }> = [];
      async register(tools: readonly object[]) {
        this.tools.push(...(tools as Array<{ id: string; name: string }>));
      }
      async searchAsync(query: string, _top: number, _origin?: 'direct', method?: 'semantic' | 'hybrid') {
        asked.push(method ?? '');
        return this.tools.filter((t) => t.name === means[query]).map((t) => ({ toolId: t.id }));
      }
    },
  };
  return { modules, embedded, asked };
}

const ranker = (semantic: () => SemanticIndex | undefined) => {
  const said: string[] = [];
  return { said, ranker: new CapabilityRanker({ semantic, failed: (e) => void said.push(e) }) };
};

describe('ranking a catalog', () => {
  it('ranks tools and skills with each method through one interface', async () => {
    const ratel = fakeRatel({ 'get rid of that watcher': 'beluga_sentinel sentinel_remove', 'join two documents': 'pdf' });
    const index = await openIndex({ home: home(), load: async () => ratel.modules });
    const r = ranker(() => index).ranker.over(CATALOG);
    await r.settled();
    expect(await r.rank('merge pdf files', 'bm25')).toEqual({ ids: ['skill:pdf'], by: 'bm25' });
    expect((await r.rank('new linear issue', 'bm25')).ids[0]).toBe('mcp:linear/create_issue');
    expect(await r.rank('get rid of that watcher', 'semantic')).toEqual({ ids: ['beluga:beluga_sentinel/sentinel_remove'], by: 'semantic' });
    expect(await r.rank('join two documents', 'hybrid')).toEqual({ ids: ['skill:pdf'], by: 'hybrid' });
    expect(ratel.asked).toEqual(['semantic', 'hybrid']);
  });

  it('a changed tool is embedded again, and the others are not', async () => {
    const ratel = fakeRatel({});
    const index = await openIndex({ home: home(), load: async () => ratel.modules });
    const r = ranker(() => index).ranker;
    await r.over(CATALOG).settled();
    expect(ratel.embedded).toHaveLength(3);
    await r.over(CATALOG.map((e) => (e.name === 'pdf' ? { ...e, description: 'Read PDF files.' } : e))).settled();
    expect(ratel.embedded.slice(3)).toEqual(['pdf']);
  });
});

describe('with ranking by meaning missing or broken', () => {
  it('BM25 ranks with no download, and nothing is said', async () => {
    const { said, ranker: r } = ranker(() => undefined);
    for (const method of RANK_METHODS) expect(await r.over(CATALOG).rank('merge pdf', method)).toEqual({ ids: ['skill:pdf'], by: 'bm25' });
    expect(said).toEqual([]);
  });

  it('BM25 ranks at once while the catalog is still being read', async () => {
    const { ranker: r } = ranker(() => index);
    const index: SemanticIndex = { over: () => new Promise(() => undefined) };
    expect(await r.over(CATALOG).rank('merge pdf', 'semantic')).toEqual({ ids: ['skill:pdf'], by: 'bm25' });
  });

  it('a failed search falls back to BM25, and is said once', async () => {
    const index: SemanticIndex = { over: async () => ({ rank: () => Promise.reject(new Error('embedder crashed')) }) };
    const { said, ranker: r } = ranker(() => index);
    const ranking = r.over(CATALOG);
    await ranking.settled();
    for (const method of ['semantic', 'hybrid', 'semantic'] as const) expect(await ranking.rank('merge pdf', method)).toEqual({ ids: ['skill:pdf'], by: 'bm25' });
    expect(said).toEqual(['embedder crashed']);
  });

  it('a catalog that can’t be read falls back too, and is said once for all catalogs', async () => {
    const index: SemanticIndex = { over: () => Promise.reject(new Error('disk full')) };
    const { said, ranker: r } = ranker(() => index);
    await r.over(CATALOG).settled();
    await r.over(CATALOG.slice(1)).settled();
    expect((await r.over(CATALOG).rank('merge pdf', 'hybrid')).by).toBe('bm25');
    expect(said).toEqual(['disk full']);
  });

  it.each([
    ['a wrong hash', 'did not match the sha512', async () => void (await fetchSemantic({ home: dir, pins: [{ name: 'x', version: '1.0.0', integrity: 'sha512-nope', size: 10 }], model: { name: 'm', url: String, files: [] }, fetchTo: async (_url, to) => writeFileSync(to, 'evil') }))],
    ['a failed load', 'addon failed to load', async () => Promise.reject(new Error('addon failed to load'))],
  ])('%s leaves BM25, with one message', async (_what, why, broken) => {
    home();
    const toasts: string[] = [];
    const feature = semanticFeature<SemanticIndex>({
      on: () => true,
      toast: (text, level) => void (level === 'warn' && toasts.push(text)),
      open: async () => {
        await broken();
        throw new Error('not reached');
      },
      says: { preparing: '', ready: '', failed: (e) => `Failed: ${e}` },
    });
    feature.follow();
    await vi.waitFor(() => expect(feature.status().state).toBe('failed'));
    feature.follow();
    const { said, ranker: r } = ranker(feature.engine);
    for (const method of RANK_METHODS) expect((await r.over(CATALOG).rank('merge pdf', method)).ids).toEqual(['skill:pdf']);
    expect([...toasts, ...said]).toEqual([expect.stringContaining(why)]);
  });

  it('a computer Ratel has no build for has no addon: Windows on Arm and Linux musl', () => {
    expect(addonFor('win32', 'arm64')).toBeUndefined();
    expect(addonFor('linux', 'x64', false)).toBeUndefined();
  });
});

describe('what others wrote', () => {
  it('is cut to a length before it is ranked', () => {
    let deep: Record<string, unknown> = { description: 'bottom' };
    for (let i = 0; i < 20_000; i++) deep = { properties: { a: deep } };
    const doc = rankedText({ id: 'mcp:x/y', kind: 'mcp', server: 'x'.repeat(5_000), name: 'y', description: 'issue '.repeat(100_000), inputSchema: { ...deep, enum: Array.from({ length: 50_000 }, () => 'issue') } });
    expect(doc.name.length).toBeLessThanOrEqual(200);
    expect(doc.description.length).toBeLessThanOrEqual(2_000);
    expect(JSON.stringify(doc.inputSchema).length).toBeLessThan(10_000);
    expect(JSON.stringify(doc)).not.toContain('bottom');
  });
});
