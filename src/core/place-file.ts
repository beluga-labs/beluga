import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Put a written file in place of another without ever holding up the thread. Windows refuses
 * to replace a file while another program has it open (Defender, the indexer, a backup). The save then waits
 * beside it as `<file>.next` and is tried again until it goes. `.next` is always a whole save, and a reader
 * takes the newer of the two, so a crash in between loses nothing.
 */

const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
const WAITS_MS = [20, 50, 100, 200, 400, 800];
const THEN_MS = 1000;
/** The most quitting waits for held files, all of them together: what still can't go stays in its `.next`. */
const QUIT_MS = 1500;

type Move = (from: string, to: string) => void;
export interface PlaceOptions {
  readonly platform?: NodeJS.Platform;
  readonly move?: Move;
}

interface Waiting {
  /** Where the newest save is: `<file>.next`, or its temp file when that is held too. */
  from: string;
  /** The held file as it was: written or deleted by somebody else since, this save is not the newest any more. */
  readonly seen: number | undefined;
  readonly move: Move;
  tries: number;
  timer?: ReturnType<typeof setTimeout>;
}
const waiting = new Map<string, Waiting>();
let onExit: (() => void) | undefined;

const nextOf = (file: string): string => `${file}.next`;
const isHeld = (err: unknown): boolean => HELD.has((err as NodeJS.ErrnoException).code ?? '');

/** When a file was last written; undefined: not there. NaN: it can't be told now. */
function writtenAt(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Number.NaN;
  }
}

function overtaken(file: string, w: Waiting): boolean {
  const now = writtenAt(file);
  return !Number.isNaN(now) && !Number.isNaN(w.seen) && now !== w.seen;
}

function remove(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // Held: older than the file it was for, so nobody reads it, and the next save takes it away.
  }
}

/** Nothing waits for `file` any more: what waited goes. */
function settle(file: string): void {
  const w = waiting.get(file);
  clearTimeout(w?.timer);
  waiting.delete(file);
  if (w) remove(w.from);
  remove(nextOf(file));
}

/** Put `from` (a finished temp file) in place of `to`: now, or as soon as nobody holds `to`. The last one placed wins. */
export function placeFile(from: string, to: string, { platform = process.platform, move = renameSync }: PlaceOptions = {}): void {
  const file = path.resolve(to);
  try {
    move(from, file);
  } catch (err) {
    if (platform !== 'win32' || !isHeld(err) || statSync(file, { throwIfNoEntry: false })?.isDirectory()) throw err;
    const next = nextOf(file);
    let at = from;
    try {
      move(from, next);
      at = next;
    } catch {
      // The new file itself is held a moment: it waits where it is.
    }
    const was = waiting.get(file);
    clearTimeout(was?.timer);
    if (was && was.from !== at && was.from !== next) remove(was.from);
    if (!onExit) process.on('exit', (onExit = () => finishPlacing()));
    const w: Waiting = { from: at, seen: writtenAt(file), move, tries: 0 };
    waiting.set(file, w);
    later(file, w);
    return;
  }
  if (platform === 'win32') settle(file);
}

function later(file: string, w: Waiting): void {
  w.timer = setTimeout(() => {
    if (tryAgain(file, w)) return;
    if (++w.tries === 15) console.warn(`[files] another program holds ${file}: its newest save waits in ${w.from}`);
    later(file, w);
  }, WAITS_MS[w.tries] ?? THEN_MS);
  w.timer.unref?.();
}

/** → whether nothing is left to do for it. */
function tryAgain(file: string, w: Waiting): boolean {
  if (!overtaken(file, w)) {
    try {
      w.move(w.from, file);
    } catch (err) {
      // Its temp file is gone (its folder was deleted): nothing to put anywhere.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        toNext(file, w);
        return false;
      }
    }
  }
  settle(file);
  return true;
}

/** A crash loses a temp file and keeps a `.next`: a save whose temp file was held at first goes there as soon as it can. */
function toNext(file: string, w: Waiting): void {
  const next = nextOf(file);
  // With no file, a `.next` counts as deleted: it stays the temp file.
  if (w.from === next || writtenAt(file) === undefined) return;
  try {
    w.move(w.from, next);
    w.from = next;
  } catch {
    // Still held.
  }
}

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Quitting: the only place that waits on the thread. What still can't go is read from its `.next` at the next start. */
export function finishPlacing(wait: (ms: number) => void = pause, under = ''): void {
  let left = QUIT_MS;
  for (const [file, w] of [...waiting]) {
    if (!file.startsWith(under)) continue;
    clearTimeout(w.timer);
    for (let i = 0; !tryAgain(file, w) && left > 0; i++) {
      const ms = Math.min(left, WAITS_MS[i] ?? THEN_MS);
      left -= ms;
      wait(ms);
    }
  }
}

/**
 * Before the files of `dir` are copied or moved away by their names: what waits for them goes in place, what a crash
 * left too. Left behind, it would be lost to the copy, and be read over the file that comes there next (another
 * account's). Throws while another program still holds one.
 */
export function landWaiting(dir: string, { platform = process.platform, move = renameSync, wait = pause }: PlaceOptions & { readonly wait?: (ms: number) => void } = {}): void {
  if (platform !== 'win32' || !existsSync(dir)) return;
  const root = path.resolve(dir) + path.sep;
  for (const name of readdirSync(root)) {
    const file = path.join(root, name.slice(0, -'.next'.length));
    if (!name.endsWith('.next') || waiting.has(file)) continue;
    const seen = writtenAt(file);
    if (newestOf(file, platform) !== file) waiting.set(file, { from: nextOf(file), seen, move, tries: 0 });
    else if (!Number.isNaN(seen)) remove(nextOf(file));
  }
  finishPlacing(wait, root);
  const held = [...waiting].filter(([file]) => file.startsWith(root));
  for (const [file, w] of held) later(file, w);
  if (held[0]) throw new Error(`Another program has ${path.basename(held[0][0])} open. Close it, or try again in a moment.`);
}

/** Where the newest save of `file` is: itself, or what waits to replace it (after a crash too). */
export function newestOf(file: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return file;
  const w = waiting.get(path.resolve(file));
  if (w) return overtaken(path.resolve(file), w) ? file : w.from;
  const next = writtenAt(nextOf(file));
  // No file at all: it was deleted after that save.
  return next !== undefined && next > (writtenAt(file) ?? Number.POSITIVE_INFINITY) ? nextOf(file) : file;
}

/** The text of the newest save of `file`. */
export function readNewest(file: string): string {
  const at = newestOf(file);
  if (at === file) return readFileSync(file, 'utf8');
  try {
    return readFileSync(at, 'utf8');
  } catch {
    // Another Beluga process put it in place just now.
    return readFileSync(file, 'utf8');
  }
}
