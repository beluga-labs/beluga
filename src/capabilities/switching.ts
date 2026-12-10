import { BAR, type Comparison } from '../shared/capability-compare.js';
import type { SearchProposal, SearchSwitchState, SearchSwitchView } from '../shared/capability-switch.js';
import { NOTHING_SEEN, type SwitchChoice } from './ports/switch-log.js';
import type { CapabilitySwitch } from './switch.js';

/**
 * Proposes the switch to you when the comparison says a search finds what your agents need, and
 * carries out what you decide. Only a screen of yours gets here: no agent has a tool or an API for it
 * (external/coverage.ts), whatever its trust.
 */
export interface SwitchingDeps {
  readonly choice: CapabilitySwitch;
  /** "Your own connections" is on. */
  readonly available: () => boolean;
  readonly comparison: () => Comparison;
  /** Servers as Beluga reaches them, and what hiding the rest saves. */
  readonly setup: () => Promise<Pick<SearchSwitchView, 'saves' | 'stays' | 'hooks'>>;
  readonly projects: () => ReadonlyArray<{ readonly root: string; readonly name: string }>;
  /** To every screen. */
  readonly show: (state: SearchSwitchState) => void;
  readonly now?: () => number;
}

/** After a no, a result counts as better when it misses a third less. */
const FEWER_MISSES = 2 / 3;

/** Whether to ask now. Pure. */
export function asksNow({ bar }: Pick<Comparison, 'bar'>, choice: SwitchChoice): boolean {
  if (choice.on || !bar.met) return false;
  if (!choice.proposed) return true;
  return choice.no === true && 1 - bar.top5 <= (1 - choice.proposed.top5) * FEWER_MISSES && bar.top5 > choice.proposed.top5;
}

export class Switching {
  private setup: Pick<SearchSwitchView, 'saves' | 'stays' | 'hooks'> = { saves: 0, stays: [], hooks: [] };
  private shown = '';

  constructor(private readonly deps: SwitchingDeps) {}

  /** Ask you when it's time to. Call when the comparison may have changed, and at the start. */
  async look(): Promise<void> {
    const { choice, available, comparison } = this.deps;
    if (!available()) return this.show();
    const result = comparison();
    if (asksNow(result, choice.choice)) {
      this.setup = await this.deps.setup();
      // Decided or turned off meanwhile.
      if (available() && asksNow(comparison(), choice.choice)) {
        const { no: _no, ...rest } = choice.choice;
        choice.change({ ...rest, no: undefined, proposed: { at: this.now(), top5: result.bar.top5 } });
      }
    } else if (this.pending) this.setup = await this.deps.setup();
    this.show();
  }

  async view(): Promise<SearchSwitchView> {
    const { choice, available, comparison, projects } = this.deps;
    const on = available();
    if (on) this.setup = await this.deps.setup();
    this.show();
    const { bar } = comparison();
    return {
      ...this.state(),
      available: on,
      ready: bar.met,
      missing: bar.met ? [] : missingOf(bar),
      ...this.setup,
      projects: projects().map(({ root, name }) => ({ root, name, on: !choice.choice.without.includes(root) })),
      ...(choice.choice.since ? { since: choice.choice.since } : {}),
      seen: choice.choice.seen,
    };
  }

  /** `early`: you saw what is missing and want it anyway. */
  turn(on: boolean, early = false): void {
    const { choice, available, comparison } = this.deps;
    const { bar } = comparison();
    if (!on) {
      // Back to your agents' own tools. Beluga asks again only with a better result than it has now.
      choice.change({ on: false, ...(choice.choice.on ? { proposed: { at: this.now(), top5: bar.top5 }, no: true as const } : {}) });
      return this.show();
    }
    if (!available()) throw new Error('Turn on “Your own connections” first: without it there is nothing to search.');
    if (!bar.met && !early) throw new Error(`There isn’t enough evidence yet: ${missingOf(bar).join(', ')}.`);
    if (!choice.choice.on) choice.change({ on: true, since: this.now(), seen: NOTHING_SEEN, no: undefined });
    this.show();
  }

  /** Your answer to the proposal with this id. One already answered, on another screen, is left as it is. */
  answer(id: string, yes: boolean): void {
    if (this.pending?.id !== id) return this.show();
    if (yes) return this.turn(true, true);
    this.deps.choice.change({ no: true });
    this.show();
  }

  project(root: string, on: boolean): void {
    if (!this.deps.projects().some((p) => p.root === root)) throw new Error('That project isn’t in Beluga any more.');
    const without = this.deps.choice.choice.without.filter((w) => w !== root);
    this.deps.choice.change({ without: on ? without : [...without, root] });
  }

  private get pending(): SearchProposal | undefined {
    const { on, proposed, no } = this.deps.choice.choice;
    if (on || no || !proposed || !this.deps.available()) return undefined;
    return { id: `search:${proposed.at}`, at: proposed.at, title: 'Let your agents search for their tools and skills?', detail: detailOf(this.setup, proposed.top5) };
  }

  private state(): SearchSwitchState {
    const { pending } = this;
    return { on: this.deps.choice.choice.on && this.deps.available(), ...(pending ? { proposal: pending } : {}) };
  }

  private show(): void {
    const state = this.state();
    const text = JSON.stringify(state);
    if (text === this.shown) return;
    this.shown = text;
    this.deps.show(state);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

const percent = (share: number): string => `${Math.floor(share * 100)}%`;

function missingOf(bar: Comparison['bar']): string[] {
  return [
    ...(bar.calls < BAR.calls ? [`${bar.calls} of ${BAR.calls} calls compared`] : []),
    ...(bar.days < BAR.days ? [`${bar.days} of ${BAR.days} days`] : []),
    ...(bar.top5 < BAR.top5 ? [`${percent(bar.top5)} found in the first 5, ${percent(BAR.top5)} needed`] : []),
  ];
}

/** The proposal's words: a line each, so the phone's card shows the result first. */
function detailOf({ saves, stays, hooks }: Pick<SearchSwitchView, 'saves' | 'stays' | 'hooks'>, top5: number): string {
  return [
    `A search had the tool or skill your agents used in its first 5 results ${percent(top5)} of the time.`,
    ...(saves >= 1_000 ? [`A new Claude chat starts with about ${Math.round(saves / 1_000).toLocaleString('en-US')}k fewer tokens.`] : []),
    'Each tool asks you as it does now. You can switch back at any time.',
    ...(stays.length ? [`Your agents keep their own connection to ${names(stays.map((s) => s.name))}: Beluga isn’t connected there.`] : []),
    ...(hooks.length ? [`Your Claude hooks for ${names(hooks)} won’t run for a tool that is called through the search.`] : []),
  ].join('\n');
}

function names(list: readonly string[], max = 6): string {
  const shown = list.slice(0, max);
  return list.length > max ? `${shown.join(', ')} and ${list.length - max} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
}
