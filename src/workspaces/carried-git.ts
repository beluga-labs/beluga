import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git, tryGit, withLockRetry } from './git.js';
import { changedFiles } from './land.js';

/**
 * Local changes that came along (carried.ts), out of a git worktree's folder while Beluga rebases it:
 * git refuses to rebase over a changed file, or over an untracked one that the base has now. They wait
 * as plain copies in a pack outside the worktree (byte for byte: a file whose line endings changed
 * would count as the task's own work), and layBack puts them back.
 */

/** A carried file the base changed too: the worktree has the base's version now. `copy`: where the carried one is ('' : it came as a delete). */
export interface CarriedKept {
  readonly path: string;
  readonly copy: string;
}

const at = (dir: string, rel: string): string => path.join(dir, ...rel.split('/'));
const lstat = (file: string) => lstatSync(file, { throwIfNoEntry: false });

/** One file (or link) copied as it is. */
function copy(from: string, to: string): void {
  mkdirSync(path.dirname(to), { recursive: true });
  if (!lstatSync(from).isSymbolicLink()) return copyFileSync(from, to);
  rmSync(to, { force: true });
  symlinkSync(readlinkSync(from), to);
}

/** Both the same file or link, or both not there. */
function same(a: string, b: string): boolean {
  const [x, y] = [lstat(a), lstat(b)];
  if (!x || !y) return !x && !y;
  if (x.isSymbolicLink() || y.isSymbolicLink()) return x.isSymbolicLink() && y.isSymbolicLink() && readlinkSync(a) === readlinkSync(b);
  return x.isFile() && y.isFile() && x.size === y.size && readFileSync(a).equals(readFileSync(b));
}

/** Each path's blob in HEAD ('' : HEAD has none). */
async function blobs(dir: string, paths: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = Object.fromEntries(paths.map((p) => [p, '']));
  // In parts: hundreds of paths never fit a Windows command line.
  for (let i = 0; i < paths.length; i += 50) {
    for (const line of (await git(dir, ['--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', ...paths.slice(i, i + 50)])).split('\0')) {
      const [meta, name] = [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)];
      if (name in out) out[name] = meta.split(' ')[2] ?? '';
    }
  }
  return out;
}

/**
 * Take `paths` (changed in `dir`, not staged) out of the folder: copied to `pack`, then as HEAD has them.
 * `remember` keeps each one's blob in HEAD ('' : none) before the folder changes, so a stop at any point
 * after it is undone by layBack.
 */
export async function takeOut(dir: string, paths: readonly string[], pack: string, remember: (aside: Record<string, string>) => Promise<void>): Promise<void> {
  const files = paths.filter((p) => !lstat(at(dir, p))?.isDirectory());
  if (!files.length) return;
  await rm(pack, { recursive: true, force: true });
  mkdirSync(pack, { recursive: true });
  for (const p of files) if (lstat(at(dir, p))) copy(at(dir, p), at(pack, p));
  const aside = await blobs(dir, files);
  await remember(aside);
  const tracked = files.filter((p) => aside[p]);
  if (tracked.length) {
    const list = `${pack}.list`;
    await writeFile(list, tracked.join('\0'));
    try {
      await withLockRetry(dir, ['--literal-pathspecs', 'checkout', '-q', 'HEAD', `--pathspec-from-file=${list}`, '--pathspec-file-nul']);
    } finally {
      await rm(list, { force: true });
    }
  }
  for (const p of files) if (!aside[p]) rmSync(at(dir, p), { force: true });
}

/**
 * takeOut's files back in the folder as they came. One that HEAD has another version of now, or that
 * was changed in the folder since, stays as it is there: the carried copy goes to `keptDir`.
 * The caller drops the pack after. → the files that did not go back.
 */
export async function layBack(dir: string, pack: string, aside: Readonly<Record<string, string>>, keptDir: string): Promise<CarriedKept[]> {
  const paths = Object.keys(aside);
  const now = await blobs(dir, paths);
  const changed = new Set(changedFiles(await git(dir, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'])));
  const kept: CarriedKept[] = [];
  for (const p of paths) {
    const [target, packed] = [at(dir, p), at(pack, p)];
    if (same(target, packed)) continue;
    const came = lstat(packed);
    if (now[p] === aside[p] && !changed.has(p)) {
      try {
        if (came) copy(packed, target);
        else rmSync(target, { force: true });
        continue;
      } catch {
        // Something is in its place (a folder, a file another program holds): kept below.
      }
    }
    // The base has this very content (the owner committed it meanwhile), its line endings aside.
    if (came && !changed.has(p) && now[p] && (await tryGit(dir, ['hash-object', `--path=${p}`, '--', packed]))?.trim() === now[p]) continue;
    if (came) copy(packed, at(keptDir, p));
    kept.push({ path: p, copy: came ? at(keptDir, p) : '' });
  }
  return kept;
}

/** A rebase that stopped midway (Beluga closed during it) is undone, when that loses no edit. */
export async function endStoppedRebase(dir: string): Promise<void> {
  const inGit = async (name: string): Promise<string> => path.resolve(dir, (await git(dir, ['rev-parse', '--git-path', name])).trim());
  if (!existsSync(await inGit('rebase-merge')) && !existsSync(await inGit('rebase-apply'))) return;
  if ((await git(dir, ['--no-optional-locks', 'status', '--porcelain'])).trim()) throw new Error('A rebase in this worktree stopped midway, with changes that are not committed.');
  await git(dir, ['rebase', '--abort']);
}

/** What the task's chat says about files that did not go back. */
export function keptWords(kept: readonly CarriedKept[], into: string): string {
  const copies = kept.filter((k) => k.copy);
  const deletes = kept.filter((k) => !k.copy).map((k) => k.path);
  const some = (l: readonly string[]): string => l.slice(0, 5).join(', ') + (l.length > 5 ? ` and ${l.length - 5} more` : '');
  return [
    copies.length ? `Changed on ${into} or here too, so your uncommitted version did not go back into this worktree: ${some(copies.map((k) => k.path))}. Your version is kept: ${some(copies.map((k) => k.copy))}.` : '',
    deletes.length ? `Deleted by you, not committed, and changed on ${into} or here since, so still in this worktree: ${some(deletes)}.` : '',
  ].filter(Boolean).join(' ');
}
