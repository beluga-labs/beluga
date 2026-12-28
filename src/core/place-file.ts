import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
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
export function placeFile(from: string, to: string, opts: PlaceOptions = {}): void {
  const file = path.resolve(to);
  const older = soon.get(file);
  if (older) letGo(file, older);
  place(from, file, opts);
}

function place(from: string, file: string, { platform = process.platform, move = renameSync }: PlaceOptions = {}): void {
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
    atExit();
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

/** A save on its way to the disk. Until it is there, readers get its text from here. */
interface Soon {
  text: () => string;
  mode: number;
  /** Changed since the write that is going on. */
  again: boolean;
  tmp?: string;
  failed: boolean;
  waiters: { readonly done: () => void; readonly failed: (err: unknown) => void }[];
}
const soon = new Map<string, Soon>();
let made = 0;
const SAVE_AGAIN_MS = 5000;

const tmpOf = (file: string): string => `${file}.${process.pid}.${++made}.soon.tmp`;

function atExit(): void {
  if (onExit) return;
  onExit = () => {
    for (const file of [...soon.keys()]) {
      try {
        saveNow(file);
      } catch (err) {
        console.warn(`[files] couldn't save ${file}:`, err);
      }
    }
    finishPlacing();
  };
  process.on('exit', onExit);
}

/**
 * Save `text` as `file` without the thread waiting for the disk: a busy one holds even a small write
 * for seconds. One write at a time per file, and what changes during it goes in the next one. Whole
 * or not at all, in order, and written before the process ends. Only a killed process loses a save
 * still on its way: a step that must not come before it waits for `savedFile`. A write that
 * fails is tried again until it goes.
 */
export function saveSoon(to: string, text: () => string, mode = 0o600): void {
  const file = path.resolve(to);
  const going = soon.get(file);
  if (going) {
    Object.assign(going, { text, mode, again: true });
    return;
  }
  const s: Soon = { text, mode, again: false, failed: false, waiters: [] };
  soon.set(file, s);
  atExit();
  void putSoon(file, s);
}

async function putSoon(file: string, s: Soon): Promise<void> {
  const mine = (): boolean => soon.get(file) === s;
  do {
    s.again = false;
    const tmp = (s.tmp = tmpOf(file));
    try {
      const text = s.text();
      const write = (): Promise<void> => writeFile(tmp, text, { mode: s.mode });
      await write().catch(async (err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        await write();
      });
      if (!mine()) return void (await rm(tmp, { force: true }).catch(() => undefined));
      let held = false;
      await rename(tmp, file).catch((err: unknown) => {
        if (!mine() || process.platform !== 'win32' || !isHeld(err)) throw err;
        held = true;
        place(tmp, file);
      });
      if (!mine()) {
        // Written on the thread meanwhile, and this older one may have landed on it.
        if (!soon.has(file)) saveSoon(file, s.text, s.mode);
        return;
      }
      s.tmp = undefined;
      if (!held && process.platform === 'win32') await settleAside(file);
      s.failed = false;
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      if (!mine()) return;
      if (!s.failed) console.warn(`[files] couldn't save ${file}, trying again:`, err);
      s.failed = true;
      for (const w of s.waiters.splice(0)) w.failed(err);
      await new Promise<void>((resolve) => void setTimeout(resolve, SAVE_AGAIN_MS).unref());
      s.again = true;
    }
  } while (s.again && mine());
  if (mine()) letGo(file, s);
}

/** settle, off the thread. */
async function settleAside(file: string): Promise<void> {
  const w = waiting.get(file);
  clearTimeout(w?.timer);
  waiting.delete(file);
  for (const old of [w?.from, nextOf(file)]) if (old) await rm(old, { force: true }).catch(() => undefined);
}

/** It is on the disk, or something newer is. */
function letGo(file: string, s: Soon): void {
  soon.delete(file);
  if (s.tmp) remove(s.tmp);
  for (const w of s.waiters.splice(0)) w.done();
}

/** Once every save of `file` asked for so far is on the disk; rejects when a write fails (it is still tried again). */
export function savedFile(to: string): Promise<void> {
  const s = soon.get(path.resolve(to));
  return s ? new Promise((done, failed) => s.waiters.push({ done, failed })) : Promise.resolve();
}

/** Write what `saveSoon` still has for `file` now, on the thread. */
export function saveNow(to: string): void {
  const file = path.resolve(to);
  const s = soon.get(file);
  if (!s) return;
  const tmp = tmpOf(file);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, s.text(), { mode: s.mode });
  placeFile(tmp, file);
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
  const root = path.resolve(dir) + path.sep;
  for (const file of [...soon.keys()]) if (file.startsWith(root)) saveNow(file);
  if (platform !== 'win32' || !existsSync(dir)) return;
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
  saveNow(file);
  if (platform !== 'win32') return file;
  const w = waiting.get(path.resolve(file));
  if (w) return overtaken(path.resolve(file), w) ? file : w.from;
  const next = writtenAt(nextOf(file));
  // No file at all: it was deleted after that save.
  return next !== undefined && next > (writtenAt(file) ?? Number.POSITIVE_INFINITY) ? nextOf(file) : file;
}

/** The text of the newest save of `file`. */
export function readNewest(file: string): string {
  const going = soon.get(path.resolve(file));
  if (going) return going.text();
  const at = newestOf(file);
  if (at === file) return readFileSync(file, 'utf8');
  try {
    return readFileSync(at, 'utf8');
  } catch {
    // Another Beluga process put it in place just now.
    return readFileSync(file, 'utf8');
  }
}
