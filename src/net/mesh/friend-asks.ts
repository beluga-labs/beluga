import { randomBytes } from 'node:crypto';
import { Bucket } from './link.js';

/**
 * Friend requests over the network itself (BLG-1041, BLG-1042), beside the room's (core/friend-offers.ts).
 *
 * - **To someone you're linked with but aren't friends with** (you share a channel): a one-time
 *   invitation only they may use goes straight to them (`fr_ask`). Accept pairs your Macs as
 *   usual, so nobody can pose as you: the pairing checks your keys.
 * - **To a friend of a friend:** you look for them by name (`fr_find`). Each friend of yours
 *   whose Beluga answers searches (`friend.search`) says which of their friends match, and only
 *   friends who said they may be found (`friend.findable`): a name and an id, at most a few, for
 *   at least two letters typed. Never the whole list, and nothing more about anyone. Your request
 *   then goes to that friend (`fr_pass`), who passes it on to them (`fr_ask` with `for`): only to
 *   their own friend, from their own friend, and only to someone who may be found.
 * - **Not now** (`fr_no`) tells the sender, so their Asked doesn't hang on; passed back the same way.
 *
 * What's pure (matching, merging, budgets) is here; the frames go through mesh.ts.
 */

/** Fewest letters a search needs (fewer would list everyone). */
export const FIND_MIN = 2;
/** Most people one friend's Mac names for one search. */
export const FIND_MAX = 8;
/** How long a search waits for friends' answers. */
export const FIND_WAIT_MS = 3_000;

/** Someone a search found: who they are, and which friends of yours know them. */
export interface FoundPerson {
  readonly peerId: string;
  readonly name: string;
  readonly via: ReadonlyArray<{ readonly peerId: string; readonly name: string }>;
}

/** Letters only, any case or accent: "Zoë" matches "zoe". */
export const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();

/** A name matches when one of its words starts with what was typed (or the whole name does). */
export function nameMatches(name: string, q: string): boolean {
  const n = fold(name);
  const f = fold(q);
  if (f.length < FIND_MIN) return false;
  return n.startsWith(f) || n.split(/[\s._-]+/).some((w) => w.startsWith(f));
}

/** Which of your friends to name for a search: matching, findable, never the one asking. */
export function matchFriends(friends: ReadonlyArray<{ readonly peerId: string; readonly name: string }>, q: string, opts: { readonly asker: string; readonly findable: (peerId: string) => boolean }): Array<{ peerId: string; name: string }> {
  return friends
    .filter((f) => f.peerId !== opts.asker && opts.findable(f.peerId) && nameMatches(f.name, q))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, FIND_MAX)
    .map((f) => ({ peerId: f.peerId, name: f.name }));
}

/** Answers from several friends as one list: a person once, with every friend who knows them. */
export function mergeFound(answers: ReadonlyArray<{ readonly via: { readonly peerId: string; readonly name: string }; readonly people: ReadonlyArray<{ readonly peerId: string; readonly name: string }> }>, skip: (peerId: string) => boolean): FoundPerson[] {
  const out = new Map<string, FoundPerson>();
  for (const a of answers) {
    for (const p of a.people) {
      if (skip(p.peerId)) continue;
      const known = out.get(p.peerId);
      out.set(p.peerId, known ? { ...known, via: [...known.via, a.via] } : { peerId: p.peerId, name: p.name, via: [a.via] });
    }
  }
  return [...out.values()].sort((a, b) => b.via.length - a.via.length || a.name.localeCompare(b.name));
}

/** Searches waiting for friends' answers, by their id. */
export class Searches {
  private readonly open = new Map<string, { readonly asked: Set<string>; readonly answers: Array<{ via: { peerId: string; name: string }; people: Array<{ peerId: string; name: string }> }>; readonly done: () => void }>();

  /** Start one: → its id, and a promise of the answers once every friend asked has answered (or time's up). */
  start(asked: readonly string[], waitMs = FIND_WAIT_MS): { rid: string; answers: Promise<ReadonlyArray<{ via: { peerId: string; name: string }; people: ReadonlyArray<{ peerId: string; name: string }> }>> } {
    const rid = randomBytes(9).toString('base64url');
    let finish!: () => void;
    const answers = new Promise<ReadonlyArray<{ via: { peerId: string; name: string }; people: ReadonlyArray<{ peerId: string; name: string }> }>>((resolve) => {
      const timer = setTimeout(() => finish(), waitMs);
      timer.unref?.();
      finish = () => {
        clearTimeout(timer);
        const rec = this.open.get(rid);
        this.open.delete(rid);
        resolve(rec?.answers ?? []);
      };
    });
    this.open.set(rid, { asked: new Set(asked), answers: [], done: () => finish() });
    if (!asked.length) finish();
    return { rid, answers };
  }

  /** A friend answered: kept only if they were asked, and once. */
  answer(rid: string, from: { peerId: string; name: string }, people: ReadonlyArray<{ peerId: string; name: string }>): void {
    const rec = this.open.get(rid);
    if (!rec?.asked.delete(from.peerId)) return;
    rec.answers.push({ via: from, people: [...people] });
    if (!rec.asked.size) rec.done();
  }
}

/** Budgets per person: searches they send you, and requests they ask you to pass on. */
export class AskBudgets {
  private readonly finds = new Map<string, Bucket>();
  private readonly passes = new Map<string, Bucket>();

  /** About one search every 2 s, 10 at once. */
  find(peerId: string): boolean {
    return this.take(this.finds, peerId, 0.5, 10);
  }

  /** About one passed-on request a minute, 5 at once. */
  pass(peerId: string): boolean {
    return this.take(this.passes, peerId, 1 / 60, 5);
  }

  private take(map: Map<string, Bucket>, peerId: string, rate: number, burst: number): boolean {
    let b = map.get(peerId);
    if (!b) {
      if (map.size > 1_000) map.clear();
      map.set(peerId, (b = new Bucket(rate, burst)));
    }
    return b.take();
  }
}

/** A friend request that came in: from them, or (`via`) passed on by your friend. */
export interface FriendAsk {
  readonly from: string;
  readonly name: string;
  readonly link: string;
  readonly expiresAt: number;
  readonly via?: { readonly peerId: string; readonly name: string };
}

/** The frames this part sends and takes (wire.ts has their shapes). */
export type AskFrame =
  | { t: 'fr_ask'; link: string; exp: number; for?: string; name?: string }
  | { t: 'fr_no'; to?: string; of?: string }
  | { t: 'fr_find'; rid: string; q: string }
  | { t: 'fr_found'; rid: string; people: Array<{ peerId: string; name: string }> }
  | { t: 'fr_pass'; to: string; link: string; exp: number; name: string };

/** What the mesh lends this part. */
export interface AskDeps {
  /** Send a frame on a link that's up now; false when they aren't linked. */
  send(peerId: string, frame: AskFrame): boolean;
  isFriend(peerId: string): boolean;
  friends(): ReadonlyArray<{ readonly peerId: string; readonly name: string }>;
  /** Linked friends whose Beluga does this. */
  linkedFriendsWith(feature: 'friend.search'): readonly string[];
  /** Their Beluga said they may be found by friends of friends. */
  findable(peerId: string): boolean;
  nameOf(peerId: string): string;
  selfName(): string;
  self: string;
  /** A one-time friend invitation only `peerId` may use. */
  invite(peerId: string): Promise<{ id: string; link: string; expiresAt: number }>;
  cancel(id: string): Promise<void>;
  onAsk(ask: FriendAsk): void;
  /** Whoever you asked said not now. */
  onNo(peerId: string): void;
}

/** Friend requests over the network: asking, finding, passing on, and saying not now. */
export class FriendAsks {
  private readonly searches = new Searches();
  private readonly budgets = new AskBudgets();
  /** This Mac answers friends' searches (a setting). */
  answering = true;

  constructor(private readonly deps: AskDeps) {}

  /** Ask someone you're linked with (you share a channel) to be friends: → when it runs out. */
  async ask(peerId: string): Promise<{ expiresAt: number }> {
    const { deps } = this;
    if (peerId === deps.self) throw new Error('That’s you');
    if (deps.isFriend(peerId)) throw new Error(`${deps.nameOf(peerId)} is already your friend`);
    const invite = await deps.invite(peerId);
    if (!deps.send(peerId, { t: 'fr_ask', link: invite.link, exp: invite.expiresAt })) {
      await deps.cancel(invite.id).catch(() => undefined);
      throw new Error(`${deps.nameOf(peerId)} isn’t online right now. Try again once they are, or send them a friend link`);
    }
    return { expiresAt: invite.expiresAt };
  }

  /** Ask a friend of a friend, passed on by that friend (`via`): → when it runs out. */
  async askThrough(peerId: string, via: string, theirName: string): Promise<{ expiresAt: number }> {
    const { deps } = this;
    if (peerId === deps.self) throw new Error('That’s you');
    if (deps.isFriend(peerId)) throw new Error(`${theirName} is already your friend`);
    if (!deps.isFriend(via)) throw new Error('Only a friend of yours can pass it on');
    const invite = await deps.invite(peerId);
    if (!deps.send(via, { t: 'fr_pass', to: peerId, link: invite.link, exp: invite.expiresAt, name: deps.selfName().slice(0, 64) })) {
      await deps.cancel(invite.id).catch(() => undefined);
      throw new Error(`${deps.nameOf(via)} isn’t online right now, so they can’t pass it on. Try again once they are`);
    }
    return { expiresAt: invite.expiresAt };
  }

  /** Friends of your friends whose names match: asked of every linked friend who answers searches. */
  async find(q: string, waitMs?: number): Promise<FoundPerson[]> {
    const { deps } = this;
    const query = q.trim().slice(0, 40);
    if (fold(query).length < FIND_MIN) return [];
    const asked = deps.linkedFriendsWith('friend.search');
    const { rid, answers } = this.searches.start(asked, waitMs);
    for (const peerId of asked) deps.send(peerId, { t: 'fr_find', rid, q: query });
    return mergeFound(await answers, (peerId) => peerId === deps.self || deps.isFriend(peerId));
  }

  /** Not now to a request: tell whoever sent it (through whoever passed it on). */
  decline(from: string, via?: string): void {
    if (via) this.deps.send(via, { t: 'fr_no', to: from });
    else this.deps.send(from, { t: 'fr_no' });
  }

  /** A frame of this part, from someone you're linked with. */
  handle(from: string, m: AskFrame): void {
    const { deps } = this;
    switch (m.t) {
      case 'fr_ask': {
        // Passed on: only by a friend of yours, about someone else.
        if (m.for) {
          if (!deps.isFriend(from) || m.for === deps.self || m.for === from || !m.name) return;
          deps.onAsk({ from: m.for, name: m.name, link: m.link, expiresAt: m.exp, via: { peerId: from, name: deps.nameOf(from) } });
          return;
        }
        deps.onAsk({ from, name: deps.nameOf(from), link: m.link, expiresAt: m.exp });
        return;
      }
      case 'fr_no':
        // Passed back by the friend who passed it on (`of`: who said it), or said by them (`to`: pass it back).
        if (m.to) {
          if (deps.isFriend(from) && deps.isFriend(m.to)) deps.send(m.to, { t: 'fr_no', of: from });
          return;
        }
        deps.onNo(m.of && deps.isFriend(from) ? m.of : from);
        return;
      case 'fr_find': {
        if (!this.answering || !deps.isFriend(from) || !this.budgets.find(from)) return;
        deps.send(from, { t: 'fr_found', rid: m.rid, people: matchFriends(deps.friends(), m.q, { asker: from, findable: deps.findable }) });
        return;
      }
      case 'fr_found':
        this.searches.answer(m.rid, { peerId: from, name: deps.nameOf(from) }, m.people);
        return;
      case 'fr_pass': {
        // Between two friends of yours, to someone who may be found, and not too often.
        if (!this.answering || !deps.isFriend(from) || !deps.isFriend(m.to) || m.to === from || !deps.findable(m.to) || !this.budgets.pass(from)) return;
        // Named as you know them, not as they call themselves.
        deps.send(m.to, { t: 'fr_ask', link: m.link, exp: m.exp, for: from, name: deps.nameOf(from).slice(0, 64) || m.name });
        return;
      }
    }
  }
}
