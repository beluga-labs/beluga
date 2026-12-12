import { ASK_KINDS, type AskKind, BAR, COMPARED_METHODS, type ComparedMethod, type Comparison, type MethodScore, type MissedCall } from '../../shared/capability-compare.js';
import { type Ask, byTime } from './ask.js';

/**
 * How well each method would have found what the agents then used, counted from what was kept for
 * each ask. Nothing is ranked here: the same asks give the same numbers. Pure.
 */

/** The methods that also learn from earlier asks, and the same one without it. */
export const ADAPTIVE: Readonly<Partial<Record<ComparedMethod, ComparedMethod>>> = { 'semantic-adaptive': 'semantic', 'hybrid-adaptive': 'hybrid' };

export interface MethodResult {
  /** Each compared call's capability: its place in the ranking, from 1; 0: not found. In the order of `compared`. */
  readonly ranks: readonly number[];
  /** The first few of the ranking that weren't used: what stood above a missed one. */
  readonly above: readonly string[];
  readonly ms: number;
  /** `decision`: the model that ranked. Another one's results don't mix with it. */
  readonly model?: string;
  /** `decision`: the model refused or was too late, so this is the first method's order, as a search would give. */
  readonly fallback?: 'refused' | 'late';
  /** A method that learns: the ask it learned from last, with its lesson (comparison.ts). Unset or empty: none. */
  readonly after?: string;
}

export interface AskResult {
  /** The calls that could be compared: their capability is still in the catalog. */
  readonly compared: readonly string[];
  /** How many tools and skills were ranked. */
  readonly candidates: number;
  /** Which catalog was ranked (its hash): results of another one don't say how a search does now. */
  readonly catalog: string;
  readonly methods: Readonly<Partial<Record<ComparedMethod, MethodResult>>>;
}

/** Each used capability's place among those that weren't: two used for one ask don't push each other down. */
export function ranksOf(ids: readonly string[], used: ReadonlyArray<readonly string[]>): { ranks: number[]; above: string[] } {
  const all = new Set(used.flat());
  const others = ids.filter((id) => !all.has(id));
  const place = new Map(ids.map((id, i) => [id, i]));
  const ranks = used.map((copies) => {
    const first = Math.min(...copies.map((id) => place.get(id) ?? Infinity));
    return first === Infinity ? 0 : ids.slice(0, first).filter((id) => !all.has(id)).length + 1;
  });
  return { ranks, above: others.slice(0, ABOVE) };
}
const ABOVE = 5;

interface Compared {
  readonly ask: Ask;
  readonly result: AskResult;
}

const DAY = 86_400_000;
const MISSED_MAX = 50;

export function comparisonOf(asks: readonly Ask[], resultOf: (id: string) => AskResult | undefined): Comparison {
  const of = (kind: AskKind): Compared[] =>
    asks
      .filter((ask) => ask.kind === kind)
      .sort(byTime)
      .flatMap((ask) => {
        const result = resultOf(ask.id);
        return result?.compared.length ? [{ ask, result }] : [];
      });
  const all: Record<AskKind, Compared[]> = { agent: of('agent'), owner: of('owner') };
  const scores = Object.fromEntries(ASK_KINDS.map((k) => [k, COMPARED_METHODS.flatMap((m) => scoreOf(m, all[k]) ?? [])])) as Record<AskKind, MethodScore[]>;
  const kind: AskKind = callsIn(all.agent) >= BAR.calls || !callsIn(all.owner) ? 'agent' : 'owner';
  const best = bestOf(all[kind], scores[kind]);
  const withBest = best ? all[kind].filter(({ result }) => result.methods[best.method]) : [];
  const days = withBest.length ? (withBest.at(-1)!.ask.at - withBest[0]!.ask.at) / DAY : 0;
  return {
    kind,
    scores,
    ...(best ? { best: best.method } : {}),
    bar: { calls: best?.calls ?? 0, days: Math.floor(days), top5: best?.top5 ?? 0, met: Boolean(best && best.calls >= BAR.calls && days >= BAR.days && best.top5 >= BAR.top5) },
    missed: best ? missedBy(best.method, withBest) : [],
    left: leftOut(asks.filter((a) => a.kind === kind), resultOf),
  };
}

function leftOut(asks: readonly Ask[], resultOf: (id: string) => AskResult | undefined): Array<{ server: string; calls: number }> {
  const calls = new Map<string, number>();
  for (const ask of asks) {
    const done = resultOf(ask.id)?.compared ?? [];
    for (const c of ask.calls) {
      if (done.includes(c.call)) continue;
      const server = c.capability.startsWith('skill:') ? 'skill' : c.capability.replace(/^\w+:/, '').replace(/[/#].*$/, '');
      calls.set(server, (calls.get(server) ?? 0) + 1);
    }
  }
  return [...calls].map(([server, n]) => ({ server, calls: n })).sort((a, b) => b.calls - a.calls || a.server.localeCompare(b.server));
}

const callsIn = (list: readonly Compared[]): number => list.reduce((n, { result }) => n + result.compared.length, 0);

function scoreOf(method: ComparedMethod, list: readonly Compared[]): MethodScore | undefined {
  const results = list.flatMap(({ result }) => result.methods[method] ?? []);
  const ranks = results.flatMap((r) => r.ranks);
  if (!ranks.length) return undefined;
  const within = (n: number): number => ranks.filter((r) => r > 0 && r <= n).length / ranks.length;
  const times = results.map((r) => r.ms).sort((a, b) => a - b);
  return { method, calls: ranks.length, top1: within(1), top5: within(5), ms: times[Math.floor((times.length - 1) / 2)]! };
}

/** The most in the top 5, then at the top. One that learns is only there when it beat itself without it, on the same calls. */
function bestOf(list: readonly Compared[], scores: readonly MethodScore[]): MethodScore | undefined {
  return scores.filter(({ method }) => !ADAPTIVE[method] || learningWins(method, ADAPTIVE[method], list)).reduce<MethodScore | undefined>((best, s) => (!best || s.top5 > best.top5 || (s.top5 === best.top5 && s.top1 > best.top1) ? s : best), undefined);
}

function learningWins(method: ComparedMethod, without: ComparedMethod, list: readonly Compared[]): boolean {
  const both = list.filter(({ result }) => result.methods[method] && result.methods[without]);
  const [mine, plain] = [scoreOf(method, both), scoreOf(without, both)];
  return Boolean(mine && plain && mine.top1 > plain.top1 && mine.top5 >= plain.top5);
}

function missedBy(method: ComparedMethod, list: readonly Compared[]): MissedCall[] {
  return list
    .flatMap(({ ask, result }) => {
      const { ranks, above } = result.methods[method]!;
      return result.compared.flatMap((call, i): MissedCall[] => {
        const used = ask.calls.find((c) => c.call === call);
        const rank = ranks[i] ?? 0;
        return used && (rank === 0 || rank > 5) ? [{ capability: used.capability, at: ask.at, ...(ask.project ? { project: ask.project } : {}), rank, candidates: result.candidates, above }] : [];
      });
    })
    .reverse()
    .slice(0, MISSED_MAX);
}
