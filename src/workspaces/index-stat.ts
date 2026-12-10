import { createHash } from 'node:crypto';
import { lstatSync, type BigIntStats } from 'node:fs';
import path from 'node:path';

/**
 * A git index taken from one checkout and made right for a copy of its files (BLG-1051). An index
 * keeps, for each file, what `stat` said when git last read it; a cloned file has the same size and
 * modification time but its own inode and change time, so git would read every file again to be
 * sure (gigabytes of assets, through Git LFS's filter). Here each entry whose file still has the
 * size and modification time git recorded (the test git itself trusts) gets the copy's own inode,
 * owner and change time, and nothing else changes: git then sees an unchanged tree at once.
 *
 * Pure on bytes but for the `stat` it's given. Says it can't for an index it shouldn't touch (split
 * or sparse, files left out of the checkout, a format it doesn't know): the caller goes the slow way.
 */

/** What git compares, from an lstat. */
export interface FileStat {
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly ino: bigint;
  readonly dev: bigint;
  readonly uid: bigint;
  readonly gid: bigint;
  readonly kind: 'file' | 'link' | 'other';
}

export interface Adopted {
  readonly index: Buffer;
  /** Entries in it, and how many now carry the copy's stat. */
  readonly entries: number;
  readonly adopted: number;
}

export interface Cant {
  readonly cant: string;
}

const SIGNATURE = 'DIRC';
const HEADER = 12;
/** ctime, mtime, dev, ino, mode, uid, gid, size: ten 32-bit fields before the object id. */
const STAT = 40;
const EXTENDED = 0x4000;
const STAGE = 0x3000;
const NAME_MASK = 0x0fff;
const SKIP_WORKTREE = 0x4000;
/** CE_VALID: `git update-index --assume-unchanged`. */
const ASSUME_VALID = 0x8000;
const MODE_TYPE = 0o170000;
const MODE_FILE = 0o100000;
const MODE_LINK = 0o120000;
const NS = 1_000_000_000n;
const U32 = 0xffff_ffffn;
/** Extensions that hold what's true of the files' content, wherever they are: kept. */
const KEPT = new Set(['TREE', 'REUC']);
/** Ones that say the index is only part of the story: not ours to patch. */
const REFUSED: Readonly<Record<string, string>> = { link: 'a split index', sdir: 'a sparse index' };

interface Entry {
  /** Where its stat fields start, and its flags. */
  readonly at: number;
  readonly flagsAt: number;
  readonly path: string;
  readonly mode: number;
  readonly staged: boolean;
}

interface Parsed {
  readonly entries: readonly Entry[];
  /** Where the entries end and the extensions start. */
  readonly end: number;
  /** Whether this git records nanoseconds (one that doesn't writes zeros and never compares them). */
  readonly nanos: boolean;
}

const u32 = (n: bigint): number => Number(n & U32);

/** Version 4's count of bytes to drop from the path before (git's offset encoding). */
function varint(buf: Buffer, at: number): { value: number; next: number } | undefined {
  let c = buf[at++];
  if (c === undefined) return undefined;
  let value = c & 127;
  while (c & 128) {
    c = buf[at++];
    if (c === undefined || value > 0x00ff_ffff) return undefined;
    value = ((value + 1) << 7) + (c & 127);
  }
  return { value, next: at };
}

function parse(buf: Buffer, hashLen: number): Parsed | Cant {
  if (buf.length < HEADER + hashLen || buf.toString('latin1', 0, 4) !== SIGNATURE) return { cant: 'not a git index' };
  const version = buf.readUInt32BE(4);
  if (version < 2 || version > 4) return { cant: `index version ${version}` };
  const count = buf.readUInt32BE(8);
  const limit = buf.length - hashLen;
  const entries: Entry[] = [];
  let nanos = false;
  let at = HEADER;
  let before = '';
  for (let i = 0; i < count; i++) {
    const flagsAt = at + STAT + hashLen;
    if (flagsAt + 2 > limit) return { cant: 'a cut-off index' };
    const flags = buf.readUInt16BE(flagsAt);
    let nameAt = flagsAt + 2;
    if (flags & EXTENDED) {
      if (version < 3) return { cant: 'extended flags in a version 2 index' };
      if (buf.readUInt16BE(nameAt) & SKIP_WORKTREE) return { cant: 'files left out of the checkout' };
      nameAt += 2;
    }
    let name: string;
    let next: number;
    if (version === 4) {
      const strip = varint(buf, nameAt);
      if (!strip) return { cant: 'a cut-off index' };
      const nul = buf.indexOf(0, strip.next);
      if (nul < 0 || nul >= limit) return { cant: 'a cut-off index' };
      const head = Buffer.from(before, 'utf8');
      if (strip.value > head.length) return { cant: 'a path that does not follow the one before' };
      name = head.toString('utf8', 0, head.length - strip.value) + buf.toString('utf8', strip.next, nul);
      next = nul + 1;
    } else {
      const len = flags & NAME_MASK;
      const nul = len < NAME_MASK ? nameAt + len : buf.indexOf(0, nameAt);
      if (nul < 0 || nul >= limit) return { cant: 'a cut-off index' };
      name = buf.toString('utf8', nameAt, nul);
      // Padded with 1 to 8 NULs so the entry is a multiple of 8 bytes long.
      next = at + ((nul - at + 8) & ~7);
    }
    if (next > limit) return { cant: 'a cut-off index' };
    if (buf.readUInt32BE(at + 4) !== 0 || buf.readUInt32BE(at + 12) !== 0) nanos = true;
    entries.push({ at, flagsAt, path: name, mode: buf.readUInt32BE(at + 24), staged: (flags & STAGE) !== 0 });
    before = name;
    at = next;
  }
  return { entries, end: at, nanos };
}

/** The extensions worth keeping after the entries, or why the index isn't ours to patch. */
function extensions(buf: Buffer, from: number, limit: number): Buffer[] | Cant {
  const kept: Buffer[] = [];
  let at = from;
  while (at < limit) {
    if (at + 8 > limit) return { cant: 'a cut-off index' };
    const name = buf.toString('latin1', at, at + 4);
    const next = at + 8 + buf.readUInt32BE(at + 4);
    if (next > limit) return { cant: 'a cut-off index' };
    const refused = REFUSED[name];
    if (refused) return { cant: refused };
    // Git may skip an extension it doesn't know only when its name starts with a capital.
    if (!/^[A-Z]/.test(name)) return { cant: `the ${name} extension` };
    if (KEPT.has(name)) kept.push(buf.subarray(at, next));
    at = next;
  }
  return kept;
}

const digest = (hashLen: number, parts: readonly Buffer[]): Buffer => {
  const h = createHash(hashLen === 32 ? 'sha256' : 'sha1');
  for (const p of parts) h.update(p);
  return h.digest();
};

/** Whether the entry at `at` records this very file as git last read it. */
function unchanged(buf: Buffer, at: number, mode: number, st: FileStat): boolean {
  const type = mode & MODE_TYPE;
  if (!((type === MODE_FILE && st.kind === 'file') || (type === MODE_LINK && st.kind === 'link'))) return false;
  if (buf.readUInt32BE(at + 36) !== u32(st.size)) return false;
  if (buf.readUInt32BE(at + 8) !== u32(st.mtimeNs / NS)) return false;
  const nsec = buf.readUInt32BE(at + 12);
  return nsec === 0 || nsec === Number(st.mtimeNs % NS);
}

export interface AdoptOptions {
  /** 20 for a SHA-1 repository, 32 for SHA-256. */
  readonly hashLen: 20 | 32;
  /** When the index was written (its file's mtime): a file changed since may not be what it says. */
  readonly writtenNs: bigint;
  /** A file of the copy, by its path in the repository; undefined when it isn't there. */
  readonly stat: (rel: string) => FileStat | undefined;
  /** Called every so often, so a long index doesn't hold everything else up. */
  readonly pause?: () => Promise<void>;
  /** Clear assume-unchanged marks (a new task's copy starts as a checkout would; a fork keeps them). */
  readonly clearAssumed?: boolean;
}

const EVERY = 2000;

/** `index`, made the copy's own. */
export async function adoptIndex(index: Buffer, opts: AdoptOptions): Promise<Adopted | Cant> {
  const { hashLen } = opts;
  const parsed = parse(index, hashLen);
  if ('cant' in parsed) return parsed;
  const limit = index.length - hashLen;
  const kept = extensions(index, parsed.end, limit);
  if ('cant' in kept) return kept;
  const trailer = index.subarray(limit);
  // `index.skipHash` leaves zeros where the checksum goes.
  const unhashed = trailer.every((b) => b === 0);
  if (!unhashed && !digest(hashLen, [index.subarray(0, limit)]).equals(trailer)) return { cant: 'an index whose checksum is off' };

  const body = Buffer.from(index.subarray(0, parsed.end));
  let adopted = 0;
  let seen = 0;
  for (const e of parsed.entries) {
    if (opts.pause && ++seen % EVERY === 0) await opts.pause();
    if (opts.clearAssumed) {
      const flags = body.readUInt16BE(e.flagsAt);
      if (flags & ASSUME_VALID) body.writeUInt16BE(flags & ~ASSUME_VALID, e.flagsAt);
    }
    if (e.staged) continue;
    const mtimeNs = BigInt(body.readUInt32BE(e.at + 8)) * NS + BigInt(body.readUInt32BE(e.at + 12));
    // Changed in the second the index was written, or after: git checks such a file's content
    // itself because the index is no newer. Ours will be, so say so the way git does (size 0).
    if (mtimeNs / NS >= opts.writtenNs / NS) {
      body.writeUInt32BE(0, e.at + 36);
      continue;
    }
    const st = opts.stat(e.path);
    if (!st || !unchanged(body, e.at, e.mode, st)) continue;
    body.writeUInt32BE(u32(st.ctimeNs / NS), e.at);
    body.writeUInt32BE(parsed.nanos ? Number(st.ctimeNs % NS) : 0, e.at + 4);
    body.writeUInt32BE(u32(st.dev), e.at + 16);
    body.writeUInt32BE(u32(st.ino), e.at + 20);
    body.writeUInt32BE(u32(st.uid), e.at + 28);
    body.writeUInt32BE(u32(st.gid), e.at + 32);
    adopted++;
  }
  const parts = [body, ...kept];
  return { index: Buffer.concat([...parts, unhashed ? Buffer.alloc(hashLen) : digest(hashLen, parts)]), entries: parsed.entries.length, adopted };
}

/**
 * How many files an index tracks and their size as checked out (what `stat` said: a Git LFS file at
 * its real size, not its pointer's), or undefined for one this can't read.
 */
export function indexTotals(index: Buffer, hashLen: 20 | 32): { files: number; bytes: number } | undefined {
  const parsed = parse(index, hashLen);
  if ('cant' in parsed) return undefined;
  let bytes = 0;
  for (const e of parsed.entries) if (!e.staged) bytes += index.readUInt32BE(e.at + 36);
  return { files: parsed.entries.length, bytes };
}

/** Each tracked file's path and size as checked out (staged conflicts left out), or undefined for an index this can't read. */
export function indexEntries(index: Buffer, hashLen: 20 | 32): Array<{ path: string; size: number }> | undefined {
  const parsed = parse(index, hashLen);
  if ('cant' in parsed) return undefined;
  return parsed.entries.filter((e) => !e.staged).map((e) => ({ path: e.path, size: index.readUInt32BE(e.at + 36) }));
}

const kindOf = (st: BigIntStats): FileStat['kind'] => (st.isFile() ? 'file' : st.isSymbolicLink() ? 'link' : 'other');

/**
 * `stat` for adoptIndex: the files under `root`, as git sees them. Git for Windows records no inode,
 * device, user or group (all 0) and takes a file's creation time for its ctime (compat/mingw.c,
 * compat/win32/fscache.c): the same here on Windows (BLG-1061).
 */
export function statUnder(root: string, platform: NodeJS.Platform = process.platform): (rel: string) => FileStat | undefined {
  return (rel) => {
    try {
      const st = lstatSync(path.join(root, rel), { bigint: true });
      if (platform === 'win32') return { size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.birthtimeNs, ino: 0n, dev: 0n, uid: 0n, gid: 0n, kind: kindOf(st) };
      return { size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, ino: st.ino, dev: st.dev, uid: st.uid, gid: st.gid, kind: kindOf(st) };
    } catch {
      return undefined;
    }
  };
}
