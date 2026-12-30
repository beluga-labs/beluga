import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CARRY_FILE_MAX, CARRY_MAX, type Carries } from '../sentinel/carry-model.js';
import { WHALE_FILE_PIECE, type WhaleMsg } from './protocol.js';

/**
 * The files of whales friends share, kept apart until this person says yes (`~/.beluga/whale-files-in/`).
 * A piece may come before the offer it belongs to, so each is kept by the share's id and the mark of its
 * content, never by a name. A file counts only when all of it is here and its content has that mark.
 */

type Piece = Extract<WhaleMsg, { k: 'whale_file' }>;

const KEEP_MS = 14 * 24 * 60 * 60_000;
/** Shares of one friend with files that wait, and what each may take: its files, and once more for a change of them. */
const SHARES_FROM_ONE = 20;
const SHARE_MAX = 2 * CARRY_MAX;
/** Pieces and whole files of one share, at most. */
const ENTRIES_MAX = 400;

export const filePieces = (bytes: Uint8Array): string[] => Array.from({ length: Math.max(1, Math.ceil(bytes.length / WHALE_FILE_PIECE)) }, (_, i) => Buffer.from(bytes.subarray(i * WHALE_FILE_PIECE, (i + 1) * WHALE_FILE_PIECE)).toString('base64'));

const keyOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 24);

/** Folders of small files, on disk or in memory (tests, the demo). */
class Shelf {
  private readonly memory = new Map<string, { readonly bytes: Uint8Array; readonly at: number }>();
  constructor(private readonly root: string | null) {}

  put(folder: string, name: string, bytes: Uint8Array, at: number): void {
    if (!this.root) return void this.memory.set(`${folder}/${name}`, { bytes, at });
    mkdirSync(path.join(this.root, folder), { recursive: true, mode: 0o700 });
    const file = path.join(this.root, folder, name);
    writeFileSync(`${file}.tmp`, bytes, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  get(folder: string, name: string): Uint8Array | undefined {
    if (!this.root) return this.memory.get(`${folder}/${name}`)?.bytes;
    try {
      return readFileSync(path.join(this.root, folder, name));
    } catch {
      return undefined;
    }
  }

  list(folder: string): Array<{ readonly name: string; readonly size: number; readonly at: number }> {
    if (!this.root) return [...this.memory].flatMap(([k, v]) => (k.startsWith(`${folder}/`) ? [{ name: k.slice(folder.length + 1), size: v.bytes.length, at: v.at }] : []));
    try {
      return readdirSync(path.join(this.root, folder)).map((name) => { const st = statSync(path.join(this.root!, folder, name)); return { name, size: st.size, at: st.mtimeMs }; });
    } catch {
      return [];
    }
  }

  folders(): string[] {
    if (!this.root) return [...new Set([...this.memory.keys()].map((k) => k.slice(0, k.indexOf('/'))))];
    try {
      return readdirSync(this.root);
    } catch {
      return [];
    }
  }

  drop(folder: string, name?: string): void {
    if (this.root) return rmSync(path.join(this.root, folder, name ?? ''), { recursive: true, force: true });
    for (const k of this.memory.keys()) if (name ? k === `${folder}/${name}` : k.startsWith(`${folder}/`)) this.memory.delete(k);
  }
}

export class WhaleInbox {
  private readonly shelf: Shelf;

  constructor(dir: string | null, private readonly now: () => number) {
    this.shelf = new Shelf(dir ? path.join(dir, 'whale-files-in') : null);
  }

  /** One friend's shares are together, so what they may leave here has an end. */
  private folder = (peer: string, share: string): string => `${keyOf(peer)}-${keyOf(share)}`;

  /** A piece came → whether its file is whole now. */
  add(peer: string, m: Piece): boolean {
    const folder = this.folder(peer, m.id);
    const bytes = Buffer.from(m.data, 'base64');
    // Each piece but the last is full: many small ones would only fill the disk with files.
    if (m.i >= m.of || (m.i < m.of - 1 ? bytes.length !== WHALE_FILE_PIECE : bytes.length > WHALE_FILE_PIECE || (m.of > 1 && !bytes.length))) return false;
    const have = this.shelf.list(folder);
    if (have.some((f) => f.name === m.sha)) return true;
    if (have.length >= ENTRIES_MAX) return false;
    if (!have.length && this.shelf.folders().filter((f) => f.startsWith(`${keyOf(peer)}-`)).length >= SHARES_FROM_ONE) return false;
    if (have.reduce((n, f) => n + f.size, 0) + bytes.length > SHARE_MAX) return false;
    const piece = (i: number): string => `${m.sha}.${i}.${m.of}`;
    this.shelf.put(folder, piece(m.i), bytes, this.now());
    const all = Array.from({ length: m.of }, (_, i) => this.shelf.get(folder, piece(i)));
    if (all.some((p) => p === undefined)) return false;
    const whole = Buffer.concat(all as Uint8Array[]);
    for (let i = 0; i < m.of; i++) this.shelf.drop(folder, piece(i));
    if (whole.length > CARRY_FILE_MAX || createHash('sha256').update(whole).digest('base64url') !== m.sha) return false;
    this.shelf.put(folder, m.sha, whole, this.now());
    return true;
  }

  get = (peer: string, share: string, sha: string): Uint8Array | undefined => this.shelf.get(this.folder(peer, share), sha);

  /** Of these files, the ones that aren't whole here. */
  lacks(peer: string, share: string, carries: Carries | undefined): string[] {
    if (!carries?.files.length) return [];
    const have = new Set(this.shelf.list(this.folder(peer, share)).map((f) => f.name));
    return carries.files.filter((f) => !have.has(f.sha)).map((f) => f.name);
  }

  /** What no version names any more goes; one that is asked for again comes again. */
  prune(peer: string, share: string, named: ReadonlySet<string>): void {
    const folder = this.folder(peer, share);
    for (const f of this.shelf.list(folder)) if (!named.has(f.name.slice(0, 43))) this.shelf.drop(folder, f.name);
  }

  forget(peer: string, share: string): void {
    this.shelf.drop(this.folder(peer, share));
  }

  /** What waited too long. */
  sweep(): void {
    for (const folder of this.shelf.folders()) if (this.shelf.list(folder).every((f) => this.now() - f.at > KEEP_MS)) this.shelf.drop(folder);
  }
}

