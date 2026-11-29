import { open, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * Where a folder names another folder (BLG-1065): the files whose bytes hold its path and the
 * symlinks that point into it. Before installed packages are reused from another checkout, nothing
 * in them may still name that checkout, or they would run (or install) there.
 *
 * A path counts only as a whole: "/code/app" is in "/code/app/x" and "/code/app", not in
 * "/code/app2" or "/code/app-old". Symlinks aren't followed: each is looked at once, as a link.
 */

const CHUNK = 1024 * 1024;
const PARALLEL = 16;

/** Bytes that may follow a path and still leave it whole: anything but a name's own characters. */
const NAME_BYTE = /[A-Za-z0-9._-]/;
const continuesName = (byte: number | undefined): boolean => byte !== undefined && NAME_BYTE.test(String.fromCharCode(byte));

/** Whether `buf` holds `needle` as a whole path. */
export function mentions(buf: Buffer, needle: Buffer): boolean {
  for (let at = buf.indexOf(needle); at >= 0; at = buf.indexOf(needle, at + 1)) {
    if (!continuesName(buf[at + needle.length])) return true;
  }
  return false;
}

/** `text` with each whole `from` path made `to` (see mentions). */
export function replacePath(text: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`${escaped}(?![A-Za-z0-9._-])`, 'g'), () => to);
}

/** Whether the file holds one of `needles` as a whole path, read a chunk at a time into `buf` (CHUNK + longest + 1 bytes). */
async function fileMentions(file: string, needles: readonly Buffer[], longest: number, buf: Buffer): Promise<boolean> {
  const handle = await open(file, 'r').catch(() => undefined);
  if (!handle) return false;
  try {
    // One more byte than the longest needle carries over, so a match across chunks (and the byte after it) is seen.
    let carry = 0;
    let pos = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, carry, CHUNK, pos);
      if (bytesRead === 0) {
        // The end: a needle right at it is whole.
        const tail = buf.subarray(0, carry);
        return needles.some((n) => tail.length >= n.length && tail.subarray(tail.length - n.length).equals(n));
      }
      pos += bytesRead;
      const view = buf.subarray(0, carry + bytesRead);
      // Only matches with their next byte read are judged here; the rest wait for the next chunk.
      const judged = view.subarray(0, view.length - 1);
      for (const n of needles) {
        for (let at = judged.indexOf(n); at >= 0 && at + n.length < view.length; at = judged.indexOf(n, at + 1)) {
          if (!continuesName(view[at + n.length])) return true;
        }
      }
      carry = Math.min(longest + 1, view.length);
      view.copy(buf, 0, view.length - carry);
    }
  } finally {
    await handle.close();
  }
}

export interface Mentions {
  /** Files (paths under the folder, "/"-separated) whose bytes name it. */
  readonly files: readonly string[];
  /** Symlinks that point into it, and where to. */
  readonly links: ReadonlyArray<{ readonly rel: string; readonly target: string }>;
}

const within = (p: string, root: string): boolean => p === root || p.startsWith(root + path.sep);

/**
 * What under `dir` names one of `roots` (absolute paths): file contents holding it whole, and
 * symlinks whose absolute target is inside it. `skip`: folders (by their path under `dir`) not looked into.
 */
export async function findMentions(dir: string, roots: readonly string[], skip: (rel: string) => boolean = () => false): Promise<Mentions> {
  const needles = [...new Set(roots)].filter(Boolean).map((r) => Buffer.from(r));
  // Nothing to look for: nothing names it.
  if (!needles.length) return { files: [], links: [] };
  const files: string[] = [];
  const links: Array<{ rel: string; target: string }> = [];
  const queue: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const entries = await readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        const target = await readlink(path.join(dir, child)).catch(() => '');
        if (path.isAbsolute(target) && roots.some((r) => within(target, r))) links.push({ rel: child, target });
      } else if (e.isDirectory()) {
        if (!skip(child)) await walk(child);
      } else if (e.isFile()) queue.push(child);
    }
  };
  await walk('');
  const longest = Math.max(...needles.map((n) => n.length));
  const worker = async (): Promise<void> => {
    // One buffer per worker, for every file it reads.
    const buf = Buffer.allocUnsafe(CHUNK + longest + 1);
    for (let rel = queue.pop(); rel !== undefined; rel = queue.pop()) {
      if (await fileMentions(path.join(dir, rel), needles, longest, buf)) files.push(rel);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return { files: files.sort(), links };
}
