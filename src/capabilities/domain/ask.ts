import { createHash } from 'node:crypto';
import type { AskKind } from '../../shared/capability-compare.js';
import { type CleanWords, wordsCleaner } from './clean-words.js';
import { alwaysVisible } from './visible.js';

/**
 * An ask: words that led an agent to capabilities, and the ones it then used. Two kinds, never
 * counted together. Pure.
 */

export interface AskedCall {
  readonly call: string;
  readonly capability: string;
  /** The other calls of it that the same words led to: they belong to this ask too, and count for nothing more. */
  readonly also?: readonly string[];
}

export const callsOf = (c: AskedCall): string[] => [c.call, ...(c.also ?? [])];

export interface Ask {
  /** The same for the same words at the same time, however often they're read. */
  readonly id: string;
  readonly kind: AskKind;
  /** When the words were written (epoch ms). */
  readonly at: number;
  readonly query: string;
  readonly runtime: string;
  readonly project?: string;
  /** Each capability once, as it was first used. */
  readonly calls: readonly AskedCall[];
}

/** What a conversation says, in order. */
export type AskEvent =
  /** A message came in. Without words: not one you wrote (Beluga's, a command's), so what follows is led by none of yours. */
  | { readonly type: 'said'; readonly at: number; readonly words?: string }
  /** The agent searched its tools by words, and what came back. */
  | { readonly type: 'search'; readonly call: string; readonly at: number; readonly words: string }
  | { readonly type: 'found'; readonly call: string; readonly capabilities: readonly string[] }
  | { readonly type: 'use'; readonly call: string; readonly capability: string };

export interface AskPlace {
  readonly runtime: string;
  readonly project?: string;
}

/** Longer than any model reads (about 512 tokens), short enough to keep. */
const QUERY_MAX = 2_000;

/** One conversation's asks. Feed it the events in order; `take` gives an ask each time it has another call. */
export class AskReader {
  private said?: Open;
  private searches: Array<Open & { readonly call: string; found: ReadonlySet<string> }> = [];

  constructor(
    private place: AskPlace,
    private readonly clean: CleanWords = wordsCleaner(),
  ) {}

  /** The conversation goes on in another folder. */
  moved(place: AskPlace): void {
    this.place = place;
  }

  take(event: AskEvent): Ask[] {
    if (event.type === 'said') {
      this.said = event.words === undefined ? undefined : this.open('owner', event.at, event.words);
      this.searches = [];
      return [];
    }
    if (event.type === 'search') {
      const open = this.open('agent', event.at, event.words);
      if (open) this.searches.push({ ...open, call: event.call, found: new Set() });
      return [];
    }
    if (event.type === 'found') {
      for (const s of this.searches) if (s.call === event.call) s.found = new Set(event.capabilities);
      return [];
    }
    if (alwaysVisible(event.capability)) return [];
    // The last search that offered it led to it. One no search offered was there already.
    const search = this.searches.filter((s) => s.found.has(event.capability)).at(-1);
    return [this.said, search].flatMap((open) => (open ? this.add(open, event) : []));
  }

  private open(kind: AskKind, at: number, words: string): Open | undefined {
    // Secrets go before anything is cut: half a key is not recognized as one.
    const query = this.clean(words).trim().slice(0, QUERY_MAX);
    return query ? { ask: { id: askId(kind, at, query), kind, at, query, ...this.place, calls: [] } } : undefined;
  }

  private add(open: Open, { call, capability }: AskedCall): Ask[] {
    const had = open.ask.calls.find((c) => c.capability === capability);
    if (had && callsOf(had).includes(call)) return [];
    open.ask = { ...open.ask, calls: had ? open.ask.calls.map((c) => (c === had ? { ...c, also: [...(c.also ?? []), call] } : c)) : [...open.ask.calls, { call, capability }] };
    return [open.ask];
  }
}

interface Open {
  ask: Ask;
}

const askId = (kind: AskKind, at: number, query: string): string => createHash('sha256').update(`${kind}\n${at}\n${query}`).digest('hex').slice(0, 24);

/** In time order; two at the same moment always the same way round. */
export const byTime = (a: Pick<Ask, 'at' | 'id'>, b: Pick<Ask, 'at' | 'id'>): number => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
