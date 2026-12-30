import { createHash, createHmac } from 'node:crypto';
import { type TeamEnvKeyStatus, type TeamEnvRelation, type TeamEnvVersion, UNSHARED, newerVersion } from '../../shared/team-env.js';

/**
 * Which team version each key's value is, on this Mac, and how it stands with each teammate's
 * (env-share.ts, BLG-1071). Pure: env-share.ts reads the files and keeps the book.
 *
 * Teammates compare values without sending them: each says, per key, an HMAC of its value keyed by
 * the id of the link between the two of you (a secret only your two Macs have), so equal values
 * match on that link and nowhere else, and nothing on the wire can be checked against a guess by
 * anyone else.
 */

/** A key's version here and a fingerprint of the value it had then (to tell a change made here since). */
export interface BookEntry extends TeamEnvVersion {
  readonly h: string;
}

/** `path\0key` → its entry. A key not in it is a value nobody shared (UNSHARED). */
export type Book = Readonly<Record<string, BookEntry>>;

export const bookKey = (path: string, key: string): string => `${path}\u0000${key}`;

export const localHash = (value: string): string => createHash('sha256').update(value).digest('base64url').slice(0, 22);

/** The fingerprint a teammate on this link may see. */
export const linkHash = (linkId: string, value: string): string => createHmac('sha256', `beluga-team-env:${linkId}`).update(value).digest('base64url').slice(0, 22);

/** One key as a teammate says it: its fingerprint for your link, its version, changed there since. */
export interface WireKey {
  readonly k: string;
  readonly h: string;
  readonly l: number;
  readonly a: string;
  readonly at: number;
  readonly c?: true;
}

export interface WireFile {
  readonly path: string;
  readonly keys: readonly WireKey[];
}

/** A key here: its version, and whether its value changed since (a change nobody shared). */
export interface Mine {
  readonly v: TeamEnvVersion;
  readonly changed: boolean;
}

export function mineOf(book: Book, path: string, key: string, value: string): Mine {
  const e = book[bookKey(path, key)];
  if (!e) return { v: UNSHARED, changed: false };
  return { v: { l: e.l, a: e.a, at: e.at }, changed: e.h !== localHash(value) };
}

/** What this Mac says on a link: every key, fingerprinted for that link. */
export function wireFiles(files: ReadonlyMap<string, ReadonlyMap<string, string>>, book: Book, linkId: string): WireFile[] {
  return [...files]
    .filter(([, vars]) => vars.size)
    .map(([p, vars]) => ({
      path: p,
      keys: [...vars]
        .map(([k, value]): WireKey => {
          const m = mineOf(book, p, k, value);
          return { k, h: linkHash(linkId, value), l: m.v.l, a: m.v.a, at: m.v.at, ...(m.changed ? { c: true as const } : {}) };
        })
        .sort((x, y) => x.k.localeCompare(y.k)),
    }))
    .sort((x, y) => x.path.localeCompare(y.path));
}

/** How their value compares with yours (both have the key). */
export function relation(mine: Mine, myHash: string, theirs: WireKey): TeamEnvRelation {
  if (myHash === theirs.h) return 'same';
  if (!theirs.c && newerVersion(theirs, mine.v)) return 'newer';
  if (!mine.changed && newerVersion(mine.v, theirs)) return 'older';
  return 'differs';
}

/** A teammate's last word on what they have. */
export interface PeerFiles {
  readonly peerId: string;
  readonly name: string;
  /** The link id their fingerprints were made for. */
  readonly linkId: string;
  readonly seen: number;
  readonly files: readonly WireFile[];
}

/** Every key here or on a teammate's Mac, and how it stands with the team. */
export function teamStatus(files: ReadonlyMap<string, ReadonlyMap<string, string>>, book: Book, peers: readonly PeerFiles[]): TeamEnvKeyStatus[] {
  const theirs = new Map<string, Map<string, WireKey>>();
  const all = new Map<string, { path: string; key: string }>();
  for (const [p, vars] of files) for (const k of vars.keys()) all.set(bookKey(p, k), { path: p, key: k });
  for (const peer of peers) {
    const keys = new Map<string, WireKey>();
    for (const f of peer.files) for (const w of f.keys) {
      keys.set(bookKey(f.path, w.k), w);
      all.set(bookKey(f.path, w.k), { path: f.path, key: w.k });
    }
    theirs.set(peer.peerId, keys);
  }
  const out: TeamEnvKeyStatus[] = [];
  for (const [id, { path: p, key }] of all) {
    const value = files.get(p)?.get(key);
    const mine = value === undefined ? undefined : mineOf(book, p, key, value);
    let newest: { peer: PeerFiles; w: WireKey } | undefined;
    const rels = peers.map((peer) => {
      const w = theirs.get(peer.peerId)?.get(id);
      const rel: TeamEnvRelation = !w ? 'missing' : !mine ? 'theirs' : relation(mine, linkHash(peer.linkId, value!), w);
      if (w && !w.c && (rel === 'theirs' || rel === 'newer' || rel === 'differs') && (!newest || newerVersion(w, newest.w))) newest = { peer, w };
      return { peerId: peer.peerId, name: peer.name, rel, seen: peer.seen };
    });
    // Someone's changed value that nobody shared still beats nothing.
    if (!newest) for (const [i, r] of rels.entries()) if (r.rel === 'theirs' || r.rel === 'differs') newest ??= { peer: peers[i]!, w: theirs.get(peers[i]!.peerId)!.get(id)! };
    const has = (rel: TeamEnvRelation): boolean => rels.some((r) => r.rel === rel);
    const state: TeamEnvKeyStatus['state'] = !mine ? 'theirs' : has('newer') ? 'newer' : has('differs') || has('older') ? 'differs' : has('same') ? 'same' : 'only-you';
    out.push({
      path: p,
      key,
      state,
      ...(mine?.changed ? { changedHere: true as const } : {}),
      ...(mine && mine.v.a ? { sharedBy: mine.v.a, sharedAt: mine.v.at } : {}),
      peers: rels,
      ...(newest && state !== 'same' && state !== 'only-you' ? { from: { peerId: newest.peer.peerId, name: newest.peer.name, ...(newest.w.at ? { at: newest.w.at } : {}) } } : {}),
    });
  }
  return out.sort((x, y) => x.path.localeCompare(y.path) || x.key.localeCompare(y.key));
}

/** The highest counter seen for a key, here or on any teammate's Mac. */
export function highest(book: Book, peers: readonly PeerFiles[], path: string, key: string): number {
  let l = book[bookKey(path, key)]?.l ?? 0;
  for (const peer of peers) for (const f of peer.files) if (f.path === path) for (const w of f.keys) if (w.k === key) l = Math.max(l, w.l);
  return l;
}
