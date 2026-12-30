import path from 'node:path';
import { z } from 'zod';
import type { SyncStore } from '../net/mesh/account-sync.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { TRUST_LEVELS } from '../shared/settings-schema.js';
import { watchNetwork } from './network.js';
import { type People, type TrustChange, stricter } from './people.js';
import type { Settings, TrustLevel } from './settings.js';

/**
 * How much you trust someone is yours, not one computer's (BLG-1909). Every computer of yours takes
 * friends' requests, so someone you blocked on one must be blocked on all. The levels stay in each
 * computer's settings (`people`); this store ("trust", net/mesh/account-sync.ts) keeps when each was
 * chosen, one item per person, so a choice about one never undoes a choice about another.
 *
 * The later choice wins. Choices from before this store have no time (0): any choice made since wins
 * over them, and of two of those the stricter one does. A level taken away stays as an item without
 * one. A computer of yours on an older Beluga doesn't know the store, and keeps its own levels.
 *
 * File: `trust-levels.json` (`self`: whose choices they are; another account's are never mixed in).
 */

const Item = z.object({
  p: z.string().min(1).max(200),
  name: z.string().max(32),
  /** Missing: the choice was taken away (they get your default). */
  trust: z.enum(TRUST_LEVELS).optional(),
  at: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
type Item = Readonly<z.infer<typeof Item>>;

type Saved = Settings['people'][string];

const STRICT: Readonly<Record<TrustLevel, number>> = { blocked: 4, ask: 3, trusted: 2, full: 1 };
const strictness = (i: Pick<Item, 'trust'>): number => (i.trust ? STRICT[i.trust] : 0);
/** The later choice; of two at the same time, the stricter. */
const wins = (a: Item, b: Item | undefined): boolean => !b || a.at > b.at || (a.at === b.at && strictness(a) > strictness(b));

export interface TrustSyncHost {
  /** The levels in this computer's settings now. */
  readonly people: () => Settings['people'];
  /** Another computer's choice, into this one's settings (undefined: taken away). */
  readonly set: (peerId: string, level: Saved | undefined) => void;
  /** These people's levels changed here: to your other computers. */
  readonly changed: (peerIds: readonly string[]) => void;
}

export class TrustSync implements SyncStore {
  readonly name = 'trust';
  private items_ = new Map<string, Item>();
  /** Whose choices these are ('' until the network ran here once). */
  private self = '';

  constructor(
    private readonly file: string | undefined,
    private readonly host: TrustSyncHost,
    private readonly now: () => number = Date.now,
  ) {
    const saved = file ? (readJson(file) as { self?: unknown; levels?: unknown } | undefined) : undefined;
    if (typeof saved?.self !== 'string') return;
    this.self = saved.self;
    for (const raw of Array.isArray(saved.levels) ? saved.levels : []) {
      const i = Item.safeParse(raw);
      if (i.success) this.items_.set(i.data.p, i.data);
    }
  }

  /**
   * The network runs here as `self`. Levels in the settings without a time are from before (0). One
   * that's missing there was lost, not taken back: a block never goes away by itself.
   */
  start(self: string): void {
    if (this.self !== self) this.items_ = new Map();
    this.self = self;
    const people = this.host.people();
    for (const [p, level] of Object.entries(people)) {
      const had = this.items_.get(p);
      if (p === self || (had && had.trust === level.trust)) continue;
      this.items_.set(p, { p, name: level.name, trust: level.trust, at: had ? this.after(had) : 0 });
    }
    this.restore();
    this.save();
  }

  /** Levels the settings lost (a file that couldn't be read): only a choice about that very person takes one away. */
  private restore(): void {
    const people = this.host.people();
    for (const i of this.items_.values()) if (i.trust && !people[i.p]) this.host.set(i.p, { name: i.name, trust: i.trust });
  }

  /** Something changed on this computer (people.ts). */
  note(c: TrustChange): void {
    if (!this.self) return;
    if ('from' in c) return this.movePeer(c.from, c.to);
    const p = c.chose;
    const level = this.host.people()[p];
    const had = this.items_.get(p);
    if (p !== this.self && level?.trust !== had?.trust) {
      this.items_.set(p, { p, name: level?.name ?? had?.name ?? '', ...(level ? { trust: level.trust } : {}), at: this.after(had) });
      this.save();
      this.host.changed([p]);
    }
    this.restore();
  }

  /**
   * A friend's identity moved: their level goes to the new id with the time it was chosen. It isn't a new
   * choice: a computer of yours that was off and hears of the move late never undoes what you chose since.
   */
  private movePeer(from: string, to: string): void {
    const old = this.items_.get(from);
    if (!old?.trust || to === this.self) return;
    const there = this.items_.get(to);
    const next: Item = there?.trust ? { ...there, trust: stricter(there.trust, old.trust), at: Math.max(there.at, old.at) } : there && there.at >= old.at ? there : { ...old, p: to };
    this.items_.set(to, next);
    this.items_.set(from, { p: from, name: old.name, at: old.at + 1 });
    if (this.host.people()[to]?.trust !== next.trust) this.host.set(to, next.trust && { name: next.name, trust: next.trust });
    this.save();
    this.host.changed([from, to]);
  }

  private after(had: Item | undefined): number {
    return Math.max(this.now(), (had?.at ?? 0) + 1);
  }

  // ---- your other computers

  versions(): Map<string, string> {
    return new Map([...this.items_.values()].map((i) => [i.p, `${i.at}.${i.trust ?? '-'}`]));
  }

  items(keys: readonly string[]): unknown[] {
    return keys.flatMap((k) => this.items_.get(k) ?? []);
  }

  take(raw: readonly unknown[]): void {
    const taken: string[] = [];
    for (const one of raw) {
      const parsed = Item.safeParse(one);
      if (!parsed.success || parsed.data.p === this.self) continue;
      const i: Item = parsed.data;
      if (!wins(i, this.items_.get(i.p))) continue;
      this.items_.set(i.p, i);
      taken.push(i.p);
      if (this.host.people()[i.p]?.trust !== i.trust) this.host.set(i.p, i.trust && { name: i.name, trust: i.trust });
    }
    if (!taken.length) return;
    this.save();
    this.host.changed(taken);
  }

  private save(): void {
    // Nothing chosen yet: no file (one here means this install has a network of its own, account/engine.ts).
    if (!this.file || !this.items_.size) return;
    try {
      writeJson(this.file, { v: 1, self: this.self, levels: [...this.items_.values()] });
    } catch {
      // Best effort: it's in memory, and written again on the next change.
    }
  }
}

/** Keep trust levels in step with your other computers whenever the network is on. `dir`: null keeps nothing (the demo). */
export function launchTrustSync(host: { readonly session: object; readonly people: People; readonly dir: string | null }): () => void {
  const { people } = host;
  let tell: ((peerIds: readonly string[]) => void) | undefined;
  let detach: (() => void) | undefined;
  const sync = new TrustSync(host.dir ? path.join(host.dir, 'trust-levels.json') : undefined, {
    people: () => people.remembered,
    set: (peerId, level) => people.adopt(peerId, level),
    changed: (peerIds) => tell?.(peerIds),
  });
  const offPeople = people.onChange((c) => sync.note(c));
  const offNetwork = watchNetwork(host.session, (service) => {
    detach?.();
    detach = undefined;
    tell = undefined;
    if (!service) return;
    const { mesh } = service;
    // An identity that moved here brought its levels along, straight into the settings (network.ts).
    people.reload();
    sync.start(mesh.peerId);
    tell = (peerIds) => mesh.account.changed(sync.name, peerIds);
    detach = mesh.account.add(sync);
  });
  return () => {
    offPeople();
    offNetwork();
    detach?.();
  };
}
