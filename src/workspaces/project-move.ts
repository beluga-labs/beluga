import { execFile } from 'node:child_process';
import { existsSync, lstatSync, renameSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { lstat, readdir, readlink, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * Move a project's folder onto another drive (BLG-1069: onto a new Dev Drive) without ever risking
 * it, and without anything that knows it by its old path noticing: Beluga, its worktrees' links,
 * the engine's recent projects, your editor. The folder is copied, the copy checked file by file
 * against it, the original set aside (renamed, on its own drive), and a junction left at its old
 * path pointing at the copy. Any step that fails puts it all back as it was. The original is only
 * thrown away (the caller sends it to the Recycle Bin) once it's all done.
 */

export interface MoveSteps {
  /** Copy the folder `from` to `to` (which isn't there yet), keeping modification times. */
  readonly copy: (from: string, to: string) => Promise<void>;
  /** Make `at` a link to the folder `to`. */
  readonly link: (to: string, at: string) => void;
}

const exec = (cmd: string, args: readonly string[], timeout: number): Promise<{ code: number; out: string }> =>
  new Promise((resolve) => {
    const child = execFile(cmd, [...args], { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve({ code: typeof child.exitCode === 'number' ? child.exitCode : err ? 16 : 0, out: String(stdout ?? '') }));
  });

/** Windows: robocopy (whole tree, data, attributes and times, junctions not followed); a directory junction (no admin needed). */
export const WINDOWS_STEPS: MoveSteps = {
  copy: async (from, to) => {
    const r = await exec('robocopy', [from, to, '/E', '/COPY:DAT', '/DCOPY:DAT', '/R:1', '/W:1', '/XJ', '/MT:16', '/NFL', '/NDL', '/NP', '/NJH'], 4 * 60 * 60_000);
    // robocopy's codes: below 8 is a copy that worked (what differs is which files it found to copy).
    if (r.code >= 8) throw new Error(`The copy stopped (robocopy ${r.code})`);
  },
  link: (to, at) => symlinkSync(to, at, 'junction'),
};

interface Entry {
  readonly size: number;
  readonly mtimeMs: number;
  readonly link?: string;
}

/** Every file (and link) under `dir`: its size and modification time, by its path under it. */
async function inventory(dir: string): Promise<Map<string, Entry>> {
  const out = new Map<string, Entry>();
  const walk = async (rel: string): Promise<void> => {
    for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? path.join(rel, e.name) : e.name;
      const at = path.join(dir, child);
      if (e.isSymbolicLink()) out.set(child, { size: 0, mtimeMs: 0, link: await readlink(at).catch(() => '') });
      else if (e.isDirectory()) await walk(child);
      else if (e.isFile()) {
        const st = await lstat(at);
        out.set(child, { size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
      }
    }
  };
  await walk('');
  return out;
}

/** The first difference between the original and its copy, in words; undefined when they're the same. */
export async function differs(original: string, copy: string): Promise<string | undefined> {
  const [a, b] = await Promise.all([inventory(original), inventory(copy)]);
  for (const [rel, e] of a) {
    const c = b.get(rel);
    if (!c) return `${rel} wasn’t copied`;
    if (c.size !== e.size) return `${rel} isn’t the same size in the copy`;
    if (e.link !== undefined ? c.link !== e.link : Math.abs(c.mtimeMs - e.mtimeMs) > 2000) return `${rel} isn’t the same in the copy`;
  }
  for (const rel of b.keys()) if (!a.has(rel)) return `${rel} is in the copy only`;
  return undefined;
}

/** Take away the link at `at` (only the link, never what it points to): a junction goes as a folder, a symlink as a file. */
function removeLink(at: string): void {
  try {
    if (!lstatSync(at).isSymbolicLink()) return;
  } catch {
    return;
  }
  try {
    unlinkSync(at);
  } catch {
    rmdirSync(at);
  }
}

export interface Moved {
  /** Where the project is now. */
  readonly to: string;
  /** The original, set aside beside its old place: to throw away (Recycle Bin) now that all went well. */
  readonly original: string;
}

/**
 * Move the folder `from` into `toParent` (as its own name there), leaving a link at `from`.
 * `check`: one more look once the link is there (git still reads it, say); throws when it doesn't.
 */
export async function moveWithLink(from: string, toParent: string, steps: MoveSteps = WINDOWS_STEPS, check: (at: string) => Promise<void> = async () => undefined, now = Date.now()): Promise<Moved> {
  const to = path.join(toParent, path.basename(from));
  if (existsSync(to)) throw new Error(`There’s already a folder called ${path.basename(from)} there`);
  const original = `${from}.beluga-moved-${now}`;
  try {
    await steps.copy(from, to);
    const diff = await differs(from, to);
    if (diff) throw new Error(`The copy isn’t whole: ${diff}`);
  } catch (err) {
    await rm(to, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  // Set aside on its own drive (a rename: instant, and refused while a program has files in it open).
  try {
    renameSync(from, original);
  } catch (err) {
    await rm(to, { recursive: true, force: true }).catch(() => undefined);
    throw new Error(`Its folder is in use (close the programs that have it open, its engine or editor, and try again): ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    steps.link(to, from);
    await check(from);
  } catch (err) {
    // Back as it was: the link goes, the original returns, the copy goes.
    removeLink(from);
    renameSync(original, from);
    await rm(to, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  return { to, original };
}
