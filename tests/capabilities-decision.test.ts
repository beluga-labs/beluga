import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AskFile } from '../src/capabilities/adapters/ask-file.js';
import { decisionModel, onThisComputer } from '../src/capabilities/adapters/decision-model.js';
import type { CatalogEntry } from '../src/capabilities/catalog.js';
import { SilentComparison } from '../src/capabilities/comparison.js';
import { decisionModelView, pickDecisionModel, pickedDecisionModel } from '../src/capabilities/decision.js';
import { CapabilityRanker } from '../src/capabilities/ranker.js';
import { LocalEndpoints } from '../src/core/local-endpoints.js';
import type { Endpoint } from '../src/core/env-vars.js';
import { initialState, Store } from '../src/core/store.js';
import type { SemanticIndex } from '../src/external/adapters/semantic-search.js';

/** A local decision model as one more ranking method (BLG-13): only on this computer, and never in the way. */

const closing: Array<() => void> = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

interface Asked {
  readonly path: string;
  readonly auth?: string;
  readonly body: { model: string; state: string; questions: { tool: { type: string; criteria: Record<string, string> } } };
}

/** llama-server's decision endpoint: the candidate whose text has `likes` in it wins. */
async function server(answer: (asked: Asked, res: http.ServerResponse) => void = choose('merge')) {
  const asked: Asked[] = [];
  const s = http.createServer((req, res) => {
    if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'd3-lite' }] }));
    let text = '';
    req.on('data', (d) => (text += d));
    req.on('end', () => {
      const one: Asked = { path: req.url!, ...(req.headers.authorization ? { auth: req.headers.authorization } : {}), body: JSON.parse(text || '{}') };
      asked.push(one);
      answer(one, res);
    });
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const stop = (): void => {
    s.closeAllConnections();
    s.close();
  };
  closing.push(stop);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, asked, stop };
}
const choose = (likes: string) => (asked: Asked, res: http.ServerResponse): void => {
  const probabilities = Object.fromEntries(Object.entries(asked.body.questions.tool.criteria).map(([id, text]) => [id, text.includes(likes) ? 0.9 : 0.01]));
  res.end(JSON.stringify({ answers: { tool: { type: 'choice', probabilities } } }));
};

const CATALOG: readonly CatalogEntry[] = [
  ...Array.from({ length: 25 }, (_, i): CatalogEntry => ({ id: `mcp:x/tool_${i}`, kind: 'mcp', server: 'x', name: `tool_${i}`, description: i === 3 ? 'merge files' : 'something else' })),
];
const index: SemanticIndex = { graph: () => ({}), over: async (docs) => ({ rank: async () => docs.map((d) => d.id!) }) };
const FIRST = CATALOG.map((e) => e.id);

async function ranking(model: ReturnType<typeof decisionModel> | undefined) {
  const r = new CapabilityRanker({ semantic: () => index, failed: () => undefined, decision: () => model }).over(CATALOG);
  await r.settled();
  return r;
}

describe('an address on this computer', () => {
  it.each(['http://localhost:8080', 'http://127.0.0.1:8080/v1', 'http://[::1]:8080'])('%s is one', (url) => expect(onThisComputer(url)).toBe(true));
  it.each(['http://box:8080', 'http://192.168.1.4:8080', 'https://api.example.com', 'http://localhost.example.com', 'http://127.0.0.1.example.com', 'http://127.0.0.1@example.com', 'http://0.0.0.0:8080', 'file:///x', 'nonsense'])('%s is refused', (url) => {
    expect(onThisComputer(url)).toBe(false);
    expect(() => decisionModel('a/b', { baseUrl: url, model: 'b' })).toThrow('on this computer');
  });
});

describe('ranking with a decision model', () => {
  it('puts the best 20 of the first method in its order, and leaves the rest', async () => {
    const s = await server();
    const r = await ranking(decisionModel('llama/d3-lite', { baseUrl: s.url, model: 'd3-lite', key: 'k' }));
    const ranked = await r.rank('join two files', 'decision');
    expect(ranked).toMatchObject({ by: 'decision', model: 'llama/d3-lite' });
    expect(ranked.ids).toEqual([FIRST[3], ...FIRST.filter((_, i) => i !== 3)]);
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0]).toMatchObject({ path: '/v1/systemone', auth: 'Bearer k', body: { model: 'd3-lite', state: 'join two files', questions: { tool: { type: 'choice' } } } });
    expect(Object.keys(s.asked[0]!.body.questions.tool.criteria)).toHaveLength(20);
  });

  it('a slow server keeps the first method’s order within the time limit', async () => {
    const s = await server(() => undefined);
    const r = await ranking(decisionModel('a/b', { baseUrl: s.url, model: 'b' }, { ms: 150 }));
    const started = performance.now();
    expect(await r.rank('join', 'decision')).toEqual({ ids: FIRST, by: 'hybrid', fellBack: { model: 'a/b', why: 'late' } });
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  it('one that drips its answer is as slow', async () => {
    const s = await server((_a, res) => {
      const drip = setInterval(() => res.write(' '), 20);
      res.on('close', () => clearInterval(drip));
    });
    const r = await ranking(decisionModel('a/b', { baseUrl: s.url, model: 'b' }, { ms: 150 }));
    expect(await r.rank('join', 'decision')).toMatchObject({ ids: FIRST, by: 'hybrid', fellBack: { why: 'late' } });
  });

  it.each<[string, Parameters<typeof server>[0]]>([
    ['an answer of another kind', (_a, res) => res.end('{"choices":[]}')],
    ['no such endpoint', (_a, res) => res.writeHead(404).end()],
    ['a redirect to another computer', (_a, res) => res.writeHead(307, { location: 'http://example.com/v1/systemone' }).end()],
  ])('%s keeps the first method’s order', async (_what, answer) => {
    const s = await server(answer);
    expect(await (await ranking(decisionModel('a/b', { baseUrl: s.url, model: 'b' }))).rank('join', 'decision')).toEqual({ ids: FIRST, by: 'hybrid' });
  });

  it('a stopped server, or none picked, keeps the first method’s order', async () => {
    const s = await server();
    s.stop();
    expect(await (await ranking(decisionModel('a/b', { baseUrl: s.url, model: 'b' }))).rank('join', 'decision')).toEqual({ ids: FIRST, by: 'hybrid' });
    expect(await (await ranking(undefined)).rank('join', 'decision')).toEqual({ ids: FIRST, by: 'hybrid' });
  });

  it('uses no proxy, whatever the environment says', async () => {
    const proxy = await server(() => undefined);
    const s = await server();
    const before = { ...process.env };
    Object.assign(process.env, { HTTP_PROXY: proxy.url, http_proxy: proxy.url, NODE_USE_ENV_PROXY: '1' });
    try {
      expect((await (await ranking(decisionModel('a/b', { baseUrl: s.url, model: 'b' }))).rank('join', 'decision')).by).toBe('decision');
    } finally {
      process.env = before;
    }
    expect(proxy.asked).toEqual([]);
  });
});

describe('picking one', () => {
  async function host(endpoints: Endpoint[]) {
    const store = new Store(initialState('room', 'auto'));
    const local = new LocalEndpoints({ endpoints: () => endpoints });
    await local.look();
    return { local, store, setPrefs: (prefs: object) => store.dispatch({ type: 'prefs', prefs } as never) } as unknown as Parameters<typeof decisionModelView>[0];
  }
  const endpoint = (id: string, baseUrl: string): Endpoint => ({ id, label: id, baseUrl, models: [] });

  it('the owner picks a local server’s model, and the comparison gets a result for it', async () => {
    const s = await server();
    const h = await host([endpoint('llama', s.url)]);
    expect(decisionModelView(h)).toEqual({ choices: [{ value: 'llama/d3-lite', label: 'd3-lite (llama)' }] });
    expect(await pickDecisionModel(h, 'llama/d3-lite')).toEqual({});
    expect(decisionModelView(h)).toMatchObject({ picked: 'llama/d3-lite', answers: true });

    const picked = pickedDecisionModel(h);
    const log = new AskFile({ file: null, now: () => 10 });
    log.put({ id: 'a', kind: 'owner', at: 1, query: 'join two documents', runtime: 'claude', calls: [{ call: 'c', capability: 'mcp:x/tool_3' }] });
    const c = new SilentComparison({
      on: () => true,
      log,
      ranker: new CapabilityRanker({ semantic: () => index, failed: () => undefined, decision: picked }),
      decision: () => picked()?.id,
      catalog: async () => ({ entries: () => CATALOG, idsOf: (id) => [id] }),
      past: { read: async () => undefined, forget: () => undefined },
    });
    c.follow();
    await c.run();
    expect(c.view().scores.owner.map((m) => [m.method, m.top1])).toEqual([['bm25', 0], ['semantic', 0], ['hybrid', 0], ['decision', 1]]);
    expect(c.view().best).toBe('decision');

    // None picked: its results go, the others stay.
    await pickDecisionModel(h, null);
    c.follow();
    expect(c.view().scores.owner.map((m) => m.method)).toEqual(['bm25', 'semantic', 'hybrid']);
    c.close();
  });

  it('an address that isn’t on this computer is neither offered nor taken', async () => {
    const s = await server();
    const h = await host([endpoint('box', 'http://192.0.2.1:1'), endpoint('llama', s.url)]);
    expect(decisionModelView(h).choices.map((c) => c.value)).toEqual(['llama/d3-lite']);
    expect((await pickDecisionModel(h, 'box/m')).error).toContain('on this computer');
    h.setPrefs({ decisionModel: 'box/m' });
    expect(pickedDecisionModel(h)()).toBeUndefined();
  }, 10_000);

  it('a server that can’t rank is not picked, and says why', async () => {
    const s = await server((_a, res) => res.writeHead(404).end());
    const h = await host([endpoint('ollama', s.url)]);
    expect((await pickDecisionModel(h, 'ollama/d3-lite')).error).toContain('/v1/systemone');
    expect(decisionModelView(h).picked).toBeUndefined();
  });
});

describe('a call the model can’t answer', () => {
  const TOO_LONG = JSON.stringify({ error: { code: 500, message: 'input (6090 tokens) is too large to process. increase the physical batch size (current batch size: 512)', type: 'server_error' } });
  const CALLS = ['first', 'second', 'third'];

  /** Three calls of yours, and a comparison whose model, server and log can be looked at. */
  function three(url: () => string, ms = 2_000, file: string | null = null) {
    let name = 'one';
    const models = new Map<string, ReturnType<typeof decisionModel>>();
    const model = () => {
      const key = `${name}@${url()}`;
      if (!models.has(key)) models.set(key, decisionModel(`llama/${name}`, { baseUrl: url(), model: name }, { ms }));
      return models.get(key)!;
    };
    const log = new AskFile({ file, now: () => 10 });
    for (const [i, query] of CALLS.entries()) log.put({ id: query, kind: 'owner', at: i + 1, query, runtime: 'claude', calls: [{ call: query, capability: 'mcp:x/tool_3' }] });
    const c = new SilentComparison({
      on: () => true,
      log,
      ranker: new CapabilityRanker({ semantic: () => index, failed: () => undefined, decision: model }),
      decision: () => model().id,
      catalog: async () => ({ entries: () => CATALOG, idsOf: (id) => [id] }),
      past: { read: async () => undefined, forget: () => undefined },
    });
    closing.push(() => c.close());
    c.follow();
    return { c, log, pick: (next: string) => ((name = next), c.follow()), decided: () => CALLS.filter((q) => log.resultOf(q)?.methods.decision) };
  }
  const refusing = (status: number, body: string) => (asked: Asked, res: http.ServerResponse): void => (asked.body.state === 'first' && asked.body.model === 'one' ? void res.writeHead(status).end(body) : choose('merge')(asked, res));

  it.each([
    ['llama-server’s “too large”', 500, TOO_LONG],
    ['a bad request', 400, '{}'],
    ['too much at once', 413, ''],
  ])('%s: the other calls get their result in the same pass, and it counts with the first method’s', async (_what, status, body) => {
    const s = await server(refusing(status, body));
    const t = three(() => s.url);
    await t.c.run();
    expect(t.decided()).toEqual(CALLS);
    expect(t.log.resultOf('first')!.methods.decision).toMatchObject({ fallback: 'refused', ranks: t.log.resultOf('first')!.methods.hybrid!.ranks });
    const scores = t.c.view().scores.owner;
    // What it needed is 4th in the first method's order, as a search would give it.
    expect(scores.find((m) => m.method === 'decision')).toMatchObject({ calls: 3, top1: 2 / 3, top5: 1 });
    expect(scores.find((m) => m.method === 'hybrid')).toMatchObject({ calls: 3 });
  });

  it('is not sent again after a restart', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'decision-'));
    closing.push(() => rmSync(dir, { recursive: true, force: true }));
    const s = await server(refusing(500, TOO_LONG));
    const before = three(() => s.url, 2_000, path.join(dir, 'asks.json'));
    await before.c.run();
    before.c.close();
    const after = three(() => s.url, 2_000, path.join(dir, 'asks.json'));
    await after.c.run();
    expect(s.asked.map((a) => a.body.state)).toEqual(CALLS);
    expect(after.decided()).toEqual(CALLS);
  });

  it('is not sent again, and another model gets it', async () => {
    const s = await server(refusing(500, TOO_LONG));
    const t = three(() => s.url);
    await t.c.run();
    await t.c.run();
    expect(s.asked.map((a) => a.body.state)).toEqual(CALLS);
    expect(t.log.resultOf('first')!.methods.decision).toMatchObject({ fallback: 'refused', model: 'llama/one' });
    t.pick('two');
    await t.c.run();
    expect(CALLS.map((q) => t.log.resultOf(q)!.methods.decision!.fallback)).toEqual([undefined, undefined, undefined]);
    expect(s.asked.slice(3).map((a) => [a.body.model, a.body.state])).toEqual(CALLS.map((q) => ['two', q]));
    // Back to the first: it's a change of model too.
    t.pick('one');
    await t.c.run();
    expect(s.asked.slice(6).map((a) => a.body.state)).toEqual(CALLS);
  });

  it.each<[string, Parameters<typeof server>[0]]>([
    ['still loading its model', (_a, res) => res.writeHead(503).end('{"error":{"message":"Loading model"}}')],
    ['broken', (_a, res) => res.writeHead(500).end('{"error":{"message":"internal error"}}')],
  ])('a server %s stops the pass at the first call, and the next pass goes on', async (_what, down) => {
    let up = false;
    const s = await server((a, res) => (up ? choose('merge')(a, res) : down!(a, res)));
    const t = three(() => s.url, 100);
    await t.c.run();
    expect(s.asked.map((a) => a.body.state)).toEqual(['first']);
    expect(t.decided()).toEqual([]);
    up = true;
    await t.c.run();
    expect(t.decided()).toEqual(CALLS);
  });

  /** `n` calls of yours, each a minute after the one before. */
  const many = (url: string, n: number, ms: number) => {
    const log = new AskFile({ file: null, now: () => 10 });
    for (let i = 0; i < n; i++) log.put({ id: `q${i}`, kind: 'owner', at: i, query: `q${i}`, runtime: 'claude', calls: [{ call: `c${i}`, capability: 'mcp:x/tool_3' }] });
    const model = decisionModel('a/b', { baseUrl: url, model: 'b' }, { ms });
    const c = new SilentComparison({ on: () => true, log, ranker: new CapabilityRanker({ semantic: () => index, failed: () => undefined, decision: () => model }), decision: () => model.id, catalog: async () => ({ entries: () => CATALOG, idsOf: (id) => [id] }), past: { read: async () => undefined, forget: () => undefined } });
    closing.push(() => c.close());
    c.follow();
    const decided = (): Array<string | undefined> => Array.from({ length: n }, (_, i) => log.resultOf(`q${i}`)?.methods.decision).map((r) => r && (r.fallback ?? 'answered'));
    return { c, decided };
  };

  it('one slow answer among 30 keeps the first method’s order, and every other call gets its own', async () => {
    const s = await server((a, res) => (a.body.state === 'q4' ? undefined : choose('merge')(a, res)));
    const t = many(s.url, 30, 400);
    await t.c.run();
    expect(t.decided()).toEqual(Array.from({ length: 30 }, (_, i) => (i === 4 ? 'late' : 'answered')));
  });

  it('a server that hangs stops the pass after two late answers in a row, and the next pass goes on', async () => {
    let up = false;
    const s = await server((a, res) => (up ? choose('merge')(a, res) : undefined));
    const t = many(s.url, 5, 100);
    await t.c.run();
    expect(s.asked.map((a) => a.body.state)).toEqual(['q0', 'q1']);
    expect(t.decided()).toEqual(['late', 'late', undefined, undefined, undefined]);
    up = true;
    await t.c.run();
    expect(t.decided()).toEqual(['late', 'late', 'answered', 'answered', 'answered']);
  });

  it('a stopped server stops the pass too', async () => {
    const gone = await server();
    gone.stop();
    let url = gone.url;
    const t = three(() => url);
    await t.c.run();
    expect(t.decided()).toEqual([]);
    expect(t.log.resultOf('first')?.methods.decision).toBeUndefined();
    url = (await server()).url;
    await t.c.run();
    expect(t.decided()).toEqual(CALLS);
  });
});
