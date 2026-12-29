import { FactoryChrome } from '../shared/factory-chrome.js';
import { FactoryTools } from '../shared/factory-tools.js';
import { awayLine } from '../shared/factory-away.js';
import { type FactoryView, SetupChecklist } from '../shared/factory.js';
import { THIS_COMPUTER, YOUR_COMPUTER } from '../shared/assistant.js';
import { PLACES_MAX, factoryFirst, isFactoryPlace, mayRunOn, placesNow } from '../shared/whale-places.js';
import { type CoverView, cantCover } from '../core/sentinel/cover.js';
import type { RunSummary, Sentinel } from '../core/sentinel/model.js';
import { type Block, type FactoryFacts, type PlaceView, type PlacesView, type WhaleFacts, blockHere, blocksOnFactory, toolBlocks } from '../core/sentinel/needs.js';

/**
 * Where your whales run, for the screens and for this computer's own side of it (docs/machines.md,
 * Where my whales run): the list as it stands, what each place lacks, and a change of the order. What a
 * factory has is asked over your link to it, and kept for a moment; one that doesn't answer lacks
 * nothing that is known, and keeps no whale from running.
 */

/** What a factory said it has is used this long when the screens ask, and asked again after this long by itself. */
const FRESH_MS = 15_000;
const AGAIN_MS = 5 * 60_000;

export interface PlacesPrefs {
  readonly whalePlaces?: readonly string[];
  readonly coverFactory?: string;
}
export interface ComputerHeard {
  readonly blocks?: readonly Block[];
}

export interface PlacesDeps {
  readonly prefs: () => PlacesPrefs;
  readonly setList: (ids: readonly string[]) => void;
  /** Turns the cover to this factory ('' none): it is asked first, and says why when it can't. */
  readonly cover: (factory: string) => Promise<void>;
  readonly here: () => { readonly id: string; readonly name: string };
  /** Your other computers that are one of you on the network. */
  readonly computers: () => ReadonlyArray<{ readonly id: string; readonly name: string; readonly online: boolean }>;
  /** What a linked one said of itself, by its id (undefined: not linked now). */
  readonly heard: (computer: string) => ComputerHeard | undefined;
  readonly factories: () => readonly FactoryView[];
  readonly call: (factory: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  readonly items: () => readonly Sentinel[];
  readonly runsOf: (id: string) => readonly RunSummary[];
  readonly lacks: (id: string) => string | undefined;
  readonly coverView: () => CoverView | undefined;
  readonly facts: (s: Sentinel) => Omit<WhaleFacts, 'runs' | 'servers'>;
  /** Your MCP servers here, by name. */
  readonly servers: () => readonly string[];
  readonly now?: () => number;
}

type Told = Pick<FactoryFacts, 'tools' | 'chrome' | 'projects' | 'programs'>;

export class WhalePlacesHere {
  private readonly told = new Map<string, { readonly at: number; readonly facts: Told }>();
  private readonly asking = new Map<string, Promise<void>>();

  constructor(private readonly deps: PlacesDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ---- this computer's own side

  /** Your order as it stands. Empty: Beluga picks. */
  private set(): readonly string[] {
    return this.deps.prefs().whalePlaces ?? [];
  }

  private list(): readonly string[] {
    return placesNow(this.deps.prefs(), this.deps.here().id, this.deps.computers().map((c) => c.id));
  }

  /** The order one whale goes by among your computers; empty: the duty decides. */
  orderOf = (id: string): readonly string[] => this.deps.items().find((s) => s.id === id)?.places?.ids ?? (this.set().length ? this.list() : []);

  /** It never runs here: another place is the only one it runs on. */
  notHere = (s: Pick<Sentinel, 'places'>): boolean => !mayRunOn(s.places, this.deps.here().id);

  /** The factory that covers comes before this computer for it. */
  factoryFirst = (s: Sentinel): boolean => {
    const factory = this.deps.prefs().coverFactory ?? '';
    return factory !== '' && (Boolean(s.places) || this.set().length > 0) && factoryFirst(s.places, this.list(), factory, this.deps.here().id);
  };

  /** Why the factory that covers never has it: it runs on another place alone. */
  elsewhereOnly = (s: Sentinel): string | undefined => {
    const factory = this.deps.prefs().coverFactory ?? '';
    if (!s.places?.only || mayRunOn(s.places, factory)) return undefined;
    return `It runs on ${this.nameOf(s.places.ids[0]!)} only`;
  };

  /** A tool it surely uses that the factory that covers doesn't have, by what that factory said last. */
  missing = (s: Sentinel): string | undefined => {
    const f = this.view(this.deps.prefs().coverFactory ?? '');
    const facts = f && this.told.get(f.id)?.facts;
    if (!f || !facts?.tools) return undefined;
    return toolBlocks(s, { runs: this.deps.runsOf(s.id) }, { name: f.name, tools: facts.tools, ...(facts.chrome ? { chrome: facts.chrome } : {}), agents: f.you.signIns }).find((b) => b.sure)?.why;
  };

  /** What the factory that covers has, asked again now and then. → whether something was asked. */
  async look(): Promise<boolean> {
    const f = this.view(this.deps.prefs().coverFactory ?? '');
    if (!f?.online || this.now() - (this.told.get(f.id)?.at ?? Number.NEGATIVE_INFINITY) < AGAIN_MS) return false;
    await this.ask(f);
    return true;
  }

  /** What this computer lacks for your whales, for your other screens. */
  blocksHere(): Block[] {
    const { name } = this.deps.here();
    return this.whales().flatMap((s) => (this.notHere(s) ? this.only(s) : (blockHere(s, this.deps.lacks(s.id), name) ?? []))).slice(0, 200);
  }

  /** It runs on another place alone, as you said. */
  private only = (s: Sentinel): Block => ({ whale: s.id, kind: 'only', what: 'its place', why: `It runs on ${this.nameOf(s.places!.ids[0]!)} only`.slice(0, 400), sure: true, fix: { do: 'places' } });

  // ---- the screens

  /** Your own that are on and start by themselves. */
  private whales = (): readonly Sentinel[] => this.deps.items().filter((s) => !s.paused && !s.from && !s.friend && !s.askedBy && s.steps.length > 0 && (s.trigger.kind !== 'manual' || (s.bot?.thinks ?? 'off') !== 'off'));

  private view = (id: string): FactoryView | undefined => this.deps.factories().find((f) => f.id === id);

  private nameOf(id: string): string {
    const here = this.deps.here();
    return id === here.id ? here.name : (this.view(id)?.name ?? this.deps.computers().find((c) => c.id === id)?.name ?? (isFactoryPlace(id) ? 'a factory you left' : 'a computer that is gone'));
  }

  async show(): Promise<PlacesView> {
    const inList = this.list().filter((id) => !isFactoryPlace(id) || this.view(id));
    // Also a factory only a whale of its own names.
    await Promise.all(this.deps.factories().filter((f) => f.online && this.now() - (this.told.get(f.id)?.at ?? Number.NEGATIVE_INFINITY) >= FRESH_MS).map((f) => this.ask(f)));
    const cover = this.deps.prefs().coverFactory ?? '';
    return {
      auto: this.set().length === 0,
      whales: this.whales().map((s) => s.id),
      places: inList.map((id) => (isFactoryPlace(id) ? this.factoryPlace(this.view(id)!, id === cover) : this.computerPlace(id))),
      more: this.deps.factories().filter((f) => !inList.includes(f.id)).map((f) => ((why) => ({ id: f.id, name: f.name, ...(why ? { why } : {}), blocks: why ? [] : this.blocksThere(f, false) }))(cantCover(f) ?? (f.online ? undefined : awayLine(f, THIS_COMPUTER)))),
    };
  }

  private computerPlace(id: string): PlaceView {
    const here = this.deps.here();
    if (id === here.id) return { id, name: here.name, kind: 'here', on: true, line: 'On now', known: true, blocks: this.blocksHere() };
    const c = this.deps.computers().find((x) => x.id === id);
    const heard = this.deps.heard(id);
    const on = heard !== undefined || c?.online === true;
    const blocks = heard?.blocks;
    return { id, name: c?.name ?? 'A computer of yours', kind: 'computer', on, line: !on ? 'Off now' : heard && !blocks ? 'On now. Its Beluga is older, so what it lacks isn’t known' : 'On now', known: blocks !== undefined, blocks: blocks ?? [] };
  }

  private factoryPlace(f: FactoryView, covers: boolean): PlaceView {
    const base = { id: f.id, name: f.name, kind: 'factory' as const, on: f.online };
    const cant = cantCover(f);
    if (cant) return { ...base, line: cant, idle: true, known: false, blocks: [] };
    if (!f.online) return { ...base, line: awayLine(f, THIS_COMPUTER), known: false, blocks: [] };
    const blocks = this.blocksThere(f, covers);
    const view = covers ? this.deps.coverView() : undefined;
    const older = view?.older ? `Runs them once ${YOUR_COMPUTER} is off: it needs a newer Beluga to come first` : undefined;
    return { ...base, line: !covers ? 'Not used now: only the first factory in the list runs them' : (view?.state === 'cant' ? view.why : older) ?? 'Ready', ...(covers ? {} : { idle: true as const }), known: true, blocks };
  }

  private blocksThere(f: FactoryView, covers: boolean): Block[] {
    const facts = this.told.get(f.id)?.facts ?? {};
    const waits = covers ? this.deps.coverView()?.waits : undefined;
    const servers = this.deps.servers();
    const said = new Map((waits ?? []).map((w) => [w.id, w.why]));
    const about: FactoryFacts = { name: f.name, agents: f.you.signIns, ...facts, said };
    const all = this.whales();
    const own = all.flatMap((s) => {
      if (!mayRunOn(s.places, f.id)) return [this.only(s)];
      return blocksOnFactory(s, { ...this.deps.facts(s), runs: this.deps.runsOf(s.id), servers }, about);
    });
    return own;
  }

  private ask(f: FactoryView): Promise<void> {
    const going = this.asking.get(f.id);
    if (going) return going;
    const work = (async (): Promise<void> => {
      const [chrome, tools, setup] = await Promise.all([this.deps.call(f.id, 'factory.chrome.status', [f.id]).then((v) => FactoryChrome.parse(v)).catch(() => undefined), this.deps.call(f.id, 'factory.tools.list', [f.id]).then((v) => FactoryTools.parse(v)).catch(() => undefined), this.deps.call(f.id, 'factory.setup.status', [f.id]).then((v) => SetupChecklist.parse(v)).catch(() => undefined)]);
      const facts: Told = {
        ...(tools ? { tools } : {}),
        ...(chrome && !chrome.cant ? { chrome: chrome.mine.state } : {}),
        ...(setup ? { projects: setup.projects, programs: Object.fromEntries(setup.tools.map((t) => [t.id, t.there])) } : {}),
      };
      this.told.set(f.id, { at: this.now(), facts });
    })().finally(() => this.asking.delete(f.id));
    this.asking.set(f.id, work);
    return work;
  }

  /** A new order. The first factory in it is the one that covers; none in it turns that off. */
  async setOrder(ids: readonly string[]): Promise<void> {
    const known = new Set([this.deps.here().id, ...this.deps.computers().map((c) => c.id), ...this.deps.factories().map((f) => f.id)]);
    const next = [...new Set(ids)].slice(0, PLACES_MAX);
    const odd = next.find((id) => !known.has(id));
    if (odd) throw new Error('One of these places is gone. Look at the list again');
    const factory = next.find(isFactoryPlace) ?? '';
    if (factory !== (this.deps.prefs().coverFactory ?? '')) await this.deps.cover(factory);
    this.deps.setList(next);
  }
}

/** This computer's, for the API, your other computers' word and the engine. */
export interface PlacesHere {
  readonly show: () => Promise<PlacesView>;
  readonly setOrder: (ids: readonly string[]) => Promise<void>;
  readonly orderOf: (id: string) => readonly string[];
  readonly notHere: (s: Pick<Sentinel, 'places'>) => boolean;
  readonly blocksHere: () => Block[];
}
const all = new WeakMap<object, PlacesHere>();
export const attachPlaces = (session: object, p: PlacesHere | undefined): void => void (p ? all.set(session, p) : all.delete(session));
export const placesOf = (session: object): PlacesHere | undefined => all.get(session);
export function needPlaces(session: object): PlacesHere {
  const p = all.get(session);
  if (!p) throw new Error('This needs the Beluga app on your own computer.');
  return p;
}
