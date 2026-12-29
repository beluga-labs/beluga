import path from 'node:path';
import type { SyncStore } from './account-sync.js';
import { readJson, writeJson } from './files.js';
import { type MoveNotice, checkMove } from './moves.js';

/**
 * The friends' identity moves this account took (BLG-1911), the same on every computer of yours. A
 * friend tells one of your computers that they moved; the signed notice itself goes on to the others
 * (store `moves`, account-sync.ts), and each checks both signatures again before it moves anything it
 * keeps under the old id. So nothing here has to be believed: a notice proves itself.
 *
 * Each is applied once on each computer (`done`): a friend who later goes back to the old id isn't
 * moved away again. File: `friend-moves.json`.
 */

const MAX_MOVES = 200;

interface Entry {
  readonly n: MoveNotice;
  readonly done: boolean;
}

/**
 * What a notice from another computer of yours does here: `full` (the old id is a friend: one friend on
 * the new id), `fold` (only the new one is), or `wait` (neither is yet: your friends list is on its
 * way). Undefined: never, it's about someone else's key.
 */
export function planSynced(n: MoveNotice, self: string, friendKey: (peerId: string) => string | undefined): 'full' | 'fold' | 'wait' | undefined {
  if (n.from.peerId === self || n.to.peerId === self) return undefined;
  const [old, next] = [friendKey(n.from.peerId), friendKey(n.to.peerId)];
  if ((old !== undefined && old !== n.from.publicKey) || (next !== undefined && next !== n.to.publicKey)) return undefined;
  return old !== undefined ? 'full' : next !== undefined ? 'fold' : 'wait';
}

const keyOf = (n: MoveNotice): string => `${n.from.peerId}|${n.to.peerId}`;

export class MoveLog implements SyncStore {
  readonly name = 'moves';
  private entries = new Map<string, Entry>();
  private readonly file: string;

  /** `took`: notices came from another computer of yours, to apply when they can be. */
  constructor(
    dir: string,
    private readonly took: (keys: readonly string[]) => void,
  ) {
    this.file = path.join(dir, 'friend-moves.json');
    const saved = readJson(this.file) as { moves?: unknown } | undefined;
    for (const e of Array.isArray(saved?.moves) ? (saved.moves as Entry[]) : []) if (e && checkMove(e.n) === undefined) this.entries.set(keyOf(e.n), { n: e.n, done: e.done === true });
  }

  /** A move this computer took itself, or applied now. → its key when it's new here. */
  done(n: MoveNotice): string | undefined {
    const key = keyOf(n);
    const had = this.entries.get(key);
    if (had?.done) return undefined;
    this.entries.set(key, { n, done: true });
    this.save();
    return had ? undefined : key;
  }

  /** The moves still to apply here, oldest first. */
  waiting(): readonly MoveNotice[] {
    return this.sorted().filter((e) => !e.done).map((e) => e.n);
  }

  /** The moves applied here, oldest first. */
  applied(): ReadonlyArray<{ readonly from: string; readonly to: string }> {
    return this.sorted().filter((e) => e.done).map(({ n }) => ({ from: n.from.peerId, to: n.to.peerId }));
  }

  versions(): Map<string, string> {
    return new Map([...this.entries].map(([key, { n }]) => [key, String(n.at)]));
  }

  items(keys: readonly string[]): unknown[] {
    return keys.flatMap((k) => this.entries.get(k)?.n ?? []);
  }

  take(raw: readonly unknown[]): void {
    const fresh: string[] = [];
    for (const one of raw) {
      if (checkMove(one) !== undefined) continue;
      const n = one as MoveNotice;
      const had = this.entries.get(keyOf(n));
      // The same move said twice (its beacon started again): the later one, still applied once.
      if (had && had.n.at >= n.at) continue;
      this.entries.set(keyOf(n), { n, done: had?.done ?? false });
      fresh.push(keyOf(n));
    }
    if (!fresh.length) return;
    this.save();
    this.took(fresh);
  }

  private sorted(): Entry[] {
    return [...this.entries.values()].sort((a, b) => a.n.at - b.n.at);
  }

  private save(): void {
    if (this.entries.size > MAX_MOVES) this.entries = new Map(this.sorted().slice(-MAX_MOVES).map((e) => [keyOf(e.n), e]));
    writeJson(this.file, { v: 1, moves: [...this.entries.values()] });
  }
}
