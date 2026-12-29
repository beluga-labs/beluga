import { z } from 'zod';
import type { ChromeView } from '../../shared/factory-chrome.js';
import type { FactoryTools, ToolRow } from '../../shared/factory-tools.js';
import { HOME_PATH, coverAgent, coverChoices, whyStays } from './cover.js';
import type { ModelChoice, RunSummary, Sentinel } from './model.js';
import { ITS_BROWSER, defOf, whaleNeeds } from './whale-def.js';

/**
 * Why a whale can't run at a place, and the one thing that fixes it (docs/machines.md, Where my
 * whales run). What it needs is read from its steps and from what its runs really used, compared
 * with what the place has. `sure`: it would not work there. Else it only may need it: a guess is
 * shown, and never keeps a whale from running. Pure and browser-safe.
 */

export const BLOCK_KINDS = ['tool', 'chrome', 'project', 'variable', 'program', 'sign-in', 'files', 'model', 'stays', 'only', 'older', 'other'] as const;

/** What fixes it, for the button. */
export const FixSchema = z.discriminatedUnion('do', [
  /** A tool that is there already: sign in, give it a value, or turn it on. */
  z.object({ do: z.literal('tool'), tool: z.string().max(40), label: z.string().max(80), how: z.enum(['sign-in', 'values', 'on', 'look']) }),
  z.object({ do: z.literal('tool-add'), label: z.string().max(80) }),
  z.object({ do: z.literal('project'), name: z.string().max(200) }),
  z.object({ do: z.literal('variable'), project: z.string().max(200), name: z.string().max(200) }),
  z.object({ do: z.literal('program'), name: z.string().max(80) }),
  z.object({ do: z.literal('agent'), agent: z.string().max(40) }),
  z.object({ do: z.literal('model') }),
  z.object({ do: z.literal('files') }),
  z.object({ do: z.literal('places') }),
  z.object({ do: z.literal('update') }),
  /** Your own Chrome there: set it up, or sign in to Claude in it. */
  z.object({ do: z.literal('chrome'), how: z.enum(['install', 'set-up', 'sign-in']) }),
]);
export type Fix = z.infer<typeof FixSchema>;

export const BlockSchema = z.object({
  /** The whale, by id. */
  whale: z.string().max(80),
  kind: z.enum(BLOCK_KINDS).catch('other'),
  /** The thing it lacks ("Slack"). */
  what: z.string().max(200),
  /** The whole reason, a sentence without its full stop. */
  why: z.string().max(400),
  sure: z.boolean(),
  fix: FixSchema.optional().catch(undefined),
});
export type Block = z.infer<typeof BlockSchema>;

// ---------------------------------------------------------------- the tools it uses

export const CHROME = 'claude-in-chrome';
const OWN = /^(?:beluga|klaud)(?:$|[_ :-])/i;

/** The servers behind the tools an agent used, from its steps ("mcp__slack__send_message …"). Beluga's own are left out. */
export const serversUsed = (steps: readonly string[]): string[] => [...new Set(steps.flatMap((s) => /^mcp__(.+?)__/.exec(s.trim())?.[1] ?? []))].filter((n) => !OWN.test(n)).slice(0, 30);

/** The one word a server is known by: `plugin:slack:slack`, `claude.ai Slack`, `claude_ai_Slack` and `slack-mcp` are all "slack". */
export function serverKey(name: string): string {
  const n = name.trim().toLowerCase().replace(/^claude[._ ]ai[ _:]/, '');
  const plugin = /^plugin[_: ](.+)$/.exec(n)?.[1];
  const last = plugin === undefined ? n : (/^(.+)[_: ]\1$/.exec(plugin)?.[1] ?? plugin.replace(/^[^_: ]+[_: ]/, ''));
  return last.split(/[^a-z0-9]+/).filter((w) => w && w !== 'mcp' && w !== 'server').join('') || last.replace(/[^a-z0-9]/g, '');
}

/** The same, for a person: "Slack". */
export function serverName(name: string): string {
  const short = name.trim().replace(/^claude[._ ]ai[ _:]/i, '').replace(/^plugin[_: ](?:(.+)[_: ]\1$|[^_: ]+[_: ])/i, (_m, same?: string) => same ?? '');
  const words = short.replace(/[_-]+/g, ' ').replace(/\b(?:mcp|server)\b/gi, '').trim() || short;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One of claude.ai's own connectors: it comes with the account, wherever that is signed in. */
const isConnector = (name: string): boolean => /^claude[._ ]ai[ _:]/i.test(name);

export interface ToolNeed {
  readonly name: string;
  readonly key: string;
  readonly sure: boolean;
}

/** Runs looked back at, and of those the last ones: a tool used in one of these is still used. */
const RUNS_BACK = 20;
const RUNS_SURE = 3;
/** How runs from before the names were kept say it ("Used send message from plugin slack slack"). */
const SAID = /^Used .+ from (.+)$/;

/**
 * The tool servers a whale uses. Sure: named in a prompt by its tools' own names, or used in one of its last
 * runs that went well. May: used longer ago, or a server you have whose name its prompt says.
 */
export function toolsOf(s: Pick<Sentinel, 'steps'>, runs: readonly Pick<RunSummary, 'state' | 'steps'>[], yours: readonly string[] = []): readonly ToolNeed[] {
  const found = new Map<string, ToolNeed>();
  const add = (name: string, sure: boolean): void => {
    const key = name === CHROME || serverKey(name) === 'claudeinchrome' ? CHROME : serverKey(name);
    if (key && !(found.get(key)?.sure ?? false)) found.set(key, { name, key, sure });
  };
  const agents = s.steps.flatMap((st) => (st.kind === 'claude' ? [st] : []));
  const ids = new Set(agents.map((st) => st.id));
  // The newest last. What a step that is gone used says nothing of it now.
  const done = runs.filter((r) => r.state === 'done' || r.state === 'needs-you').slice(-RUNS_BACK).reverse();
  done.forEach((r, i) => {
    for (const st of r.steps) {
      if (!ids.has(st.id)) continue;
      const names = st.used ?? (st.looked ?? []).flatMap((l) => SAID.exec(l)?.[1] ?? []).filter((n) => !/beluga|klaud|\bpod\b|whale/i.test(n));
      for (const n of names) add(n, i < RUNS_SURE);
    }
  });
  const text = agents.map((st) => st.prompt).join('\n');
  for (const n of serversUsed([...text.matchAll(/mcp__.+?__/g)].map((m) => m[0]))) add(n, true);
  if (ITS_BROWSER.test(text)) add(CHROME, false);
  for (const n of yours) {
    const word = serverName(n);
    if (word.length > 2 && new RegExp(`(?:^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text)) add(n, false);
  }
  return [...found.values()];
}

// ---------------------------------------------------------------- on a factory

/** What a factory has, as far as it told: a part that isn't there isn't known. */
export interface FactoryFacts {
  readonly name: string;
  readonly tools?: FactoryTools;
  /** Your own Chrome there, once that factory can have one. */
  readonly chrome?: ChromeView['state'];
  readonly projects?: ReadonlyArray<{ readonly name: string; readonly variables: readonly string[] }>;
  /** Programs it looked for, by name: there or not. */
  readonly programs?: Readonly<Record<string, boolean>>;
  /** The agents you are signed in to there yourself. */
  readonly agents: readonly string[];
  /** What the factory said itself about one it tried. */
  readonly said?: ReadonlyMap<string, string>;
}

export interface WhaleFacts {
  readonly runs: readonly Pick<RunSummary, 'state' | 'steps'>[];
  readonly pick: ModelChoice;
  readonly project?: { readonly name: string };
  /** The variables it finds on this computer, by name. */
  readonly has: readonly string[];
  /** Variables of its own, which never go along. */
  readonly own?: readonly string[];
  /** Your servers here, by name. */
  readonly servers?: readonly string[];
  readonly plastic?: (projectId: string | undefined) => boolean;
}

/** The tools of yours there that have this name, and the factory's own that everyone may use. */
const rowOf = (tools: FactoryTools, key: string): ToolRow | undefined => {
  const all = [...tools.mine, ...tools.factory.filter((t) => t.forAll)].filter((t) => serverKey(t.name) === key || serverKey(t.label) === key);
  return all.find((t) => t.state === 'ready') ?? all[0];
};

/** What it lacks of the tools it uses there. */
export function toolBlocks(s: Pick<Sentinel, 'id' | 'steps'>, w: Pick<WhaleFacts, 'runs' | 'servers'>, f: Pick<FactoryFacts, 'name' | 'tools' | 'agents' | 'chrome'>): Block[] {
  return toolsOf(s, w.runs, w.servers).flatMap((need): Block[] => {
    const uses = need.sure ? 'It uses' : 'It may need';
    if (need.key === CHROME && f.chrome) {
      if (f.chrome === 'ready' || f.chrome === 'starting' || f.chrome === 'failed') return [];
      const how = f.chrome === 'missing' ? 'install' : f.chrome === 'new' ? 'set-up' : 'sign-in';
      const why = how === 'install' ? `Chrome isn’t installed on ${f.name} yet` : how === 'set-up' ? `You have no Chrome of your own on ${f.name} yet` : `Your Chrome on ${f.name} isn’t signed in to Claude`;
      return [{ whale: s.id, kind: 'chrome', what: 'Chrome', sure: need.sure, why: `${uses} Chrome. ${why}`, fix: { do: 'chrome', how } }];
    }
    if (need.key === CHROME) return [{ whale: s.id, kind: 'chrome', what: 'Chrome', sure: need.sure, why: `${uses} your Chrome, where you are signed in. ${f.name} has none of yours` }];
    if (isConnector(need.name) && f.agents.includes('claude')) return [];
    const what = serverName(need.name);
    const block = (why: string, sure: boolean, fix?: Fix): Block => ({ whale: s.id, kind: 'tool', what, sure, why, ...(fix ? { fix } : {}) });
    if (!f.tools) return [block(`${uses} ${what}, and ${f.name} can’t say yet which tools it has`, false)];
    const row = rowOf(f.tools, need.key);
    if (!row) return [block(`${uses} ${what}, which isn’t set up on ${f.name}`, need.sure, { do: 'tool-add', label: what })];
    if (row.state === 'ready') return [];
    const fix = (how: 'sign-in' | 'values' | 'on' | 'look'): Fix => ({ do: 'tool', tool: row.id, label: row.label, how });
    if (row.state === 'sign-in') return [block(`${uses} ${what}. You aren’t signed in to it on ${f.name}`, need.sure, fix('sign-in'))];
    if (row.state === 'values') return [block(`${uses} ${what}, which needs ${row.missing?.join(', ') || 'a key'} on ${f.name}`, need.sure, fix('values'))];
    if (row.state === 'off') return [block(`${uses} ${what}, which is turned off on ${f.name}`, need.sure, fix('on'))];
    return [block(`${uses} ${what}, which doesn’t work on ${f.name}${row.why ? `: ${row.why}` : ''}`.slice(0, 400), need.sure, fix('look'))];
  });
}

const PROGRAM_AS: Readonly<Record<string, string>> = { python3: 'python', npm: 'node', npx: 'node' };
const AGENT: Readonly<Record<string, string>> = { claude: 'Claude', codex: 'Codex' };

/** Everything that keeps a whale from running on a factory you are in, or may. */
export function blocksOnFactory(s: Sentinel, w: WhaleFacts, f: FactoryFacts): Block[] {
  const at = { whale: s.id };
  const stays = whyStays(s, { pick: () => w.pick, ...(w.plastic ? { plastic: w.plastic } : {}) });
  if (stays) {
    const files = HOME_PATH.test(JSON.stringify(s.steps));
    const model = /^Its model runs on/.test(stays);
    return [{ ...at, kind: files ? 'files' : model ? 'model' : 'stays', what: files ? 'its files' : model ? 'its model' : 'this computer', why: stays, sure: true, ...(files ? { fix: { do: 'files' as const } } : model ? { fix: { do: 'model' as const } } : {}) }];
  }
  const out: Block[] = [];
  const agent = s.steps.flatMap((st) => (st.kind === 'claude' ? [coverChoices(st, w.pick).map(coverAgent)] : [])).find((c) => !c.some((a) => f.agents.includes(a)))?.[0];
  if (agent) out.push({ ...at, kind: 'sign-in', what: AGENT[agent] ?? agent, why: `You aren’t signed in to ${AGENT[agent] ?? agent} on ${f.name}`, sure: true, fix: { do: 'agent', agent } });
  let needs: ReturnType<typeof whaleNeeds> | undefined;
  try {
    needs = whaleNeeds(defOf(s, w.project));
  } catch {
    // One that can't be read this way shows what else is known of it.
  }
  const projects = f.projects;
  if (needs && projects) {
    const gone = needs.projects.filter((p) => !projects.some((x) => x.name.toLowerCase() === p.name.toLowerCase()));
    for (const p of gone) out.push({ ...at, kind: 'project', what: p.name, why: `${f.name} doesn’t have the project ${p.name}`, sure: true, fix: { do: 'project', name: p.name } });
    const project = w.project && projects.find((x) => x.name.toLowerCase() === w.project!.name.toLowerCase());
    if (!gone.length) {
      // Only what it finds here: one missing here too is its own news.
      const lacks = needs.variables.filter((v) => (w.has.includes(v) || w.own?.includes(v)) && !project?.variables.includes(v));
      for (const name of lacks) out.push({ ...at, kind: 'variable', what: name, why: `${name} isn’t set on ${f.name}`, sure: true, ...(project ? { fix: { do: 'variable' as const, project: project.name, name } } : {}) });
    }
  }
  for (const p of needs && f.programs ? needs.programs : []) {
    const known = PROGRAM_AS[p] ?? p;
    if (f.programs![known] === false) out.push({ ...at, kind: 'program', what: p, why: `${p} isn’t installed on ${f.name}`, sure: true, fix: { do: 'program', name: known } });
  }
  out.push(...toolBlocks(s, w, f));
  const said = f.said?.get(s.id);
  if (said && !out.some((b) => b.sure)) out.push({ ...at, kind: 'other', what: 'something', why: said.slice(0, 400), sure: true });
  return out;
}

// ---------------------------------------------------------------- on a computer of yours

/** What this computer lacks, in the words of can-run-here.ts ("the file mail.py"), as a reason others can show. */
export function blockHere(s: Pick<Sentinel, 'id' | 'away'>, lacks: string | undefined, name: string): Block | undefined {
  if (s.away) return { whale: s.id, kind: 'project', what: s.away.name, why: `${name} doesn’t have the project ${s.away.name}`, sure: true };
  const [, thing, what] = /^the (file|program|variable) (.+)$/.exec(lacks ?? '') ?? [];
  if (!lacks || !what) return undefined;
  const kind = thing === 'file' ? 'files' : thing === 'program' ? 'program' : 'variable';
  return { whale: s.id, kind, what, why: `${name} doesn’t have ${lacks}`.slice(0, 400), sure: true, ...(kind === 'files' ? { fix: { do: 'files' as const } } : {}) };
}

// ---------------------------------------------------------------- shown together

export interface BlockGroup {
  readonly key: string;
  readonly kind: Block['kind'];
  readonly what: string;
  readonly fix?: Fix;
  readonly sure: boolean;
  readonly blocks: readonly Block[];
}

/** One line for each thing to fix, the one that helps most whales first; guesses and what can't be fixed come last. */
export function grouped(blocks: readonly Block[]): readonly BlockGroup[] {
  const by = new Map<string, Block[]>();
  for (const b of blocks) {
    const key = b.fix ? JSON.stringify(b.fix) : b.kind === 'chrome' ? 'chrome' : `${b.kind} ${b.why}`;
    by.set(key, [...(by.get(key) ?? []), b]);
  }
  return [...by]
    .map(([key, list]): BlockGroup => ({ key, kind: list[0]!.kind, what: list[0]!.what, ...(list[0]!.fix ? { fix: list[0]!.fix } : {}), sure: list.some((b) => b.sure), blocks: list }))
    .sort((a, b) => Number(b.sure) - Number(a.sure) || Number(Boolean(b.fix)) - Number(Boolean(a.fix)) || b.blocks.length - a.blocks.length);
}

/** The whales that can't run there, each once. */
export const stopped = (blocks: readonly Block[]): ReadonlySet<string> => new Set(blocks.filter((b) => b.sure).map((b) => b.whale));

// ---------------------------------------------------------------- what the screens get (sentinel.places)

export interface PlaceView {
  readonly id: string;
  readonly name: string;
  readonly kind: 'here' | 'computer' | 'factory';
  readonly on: boolean;
  /** How it stands, in a few words. */
  readonly line: string;
  /** It isn't used as it stands in the list (a second factory, an older Beluga): `line` says why. */
  readonly idle?: true;
  /** What it lacks is known: `blocks` is all of it. */
  readonly known: boolean;
  readonly blocks: readonly Block[];
}
export interface PlacesView {
  /** Beluga picks: no order is set. */
  readonly auto: boolean;
  /** Your whales that start by themselves, by id. */
  readonly whales: readonly string[];
  readonly places: readonly PlaceView[];
  /** Factories you are in that aren't in the list; `why`: it can't be added now. */
  readonly more: ReadonlyArray<{ readonly id: string; readonly name: string; readonly why?: string; readonly blocks: readonly Block[] }>;
}

/** How many of your whales can run at a place. */
export const canRun = (v: Pick<PlacesView, 'whales'>, p: Pick<PlaceView, 'blocks'>): number => v.whales.length - stopped(p.blocks).size;
