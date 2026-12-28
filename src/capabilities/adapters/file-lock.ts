import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * One holder at a time for something that two Belugas on this computer share (a file, a refresh
 * token). A lock is a file with its holder's process and a mark of its own. It is given up when that
 * process is gone, or when nobody kept it fresh for a while (its number can be another program's by then).
 */

const STALE_MS = 30_000;
const FRESH_MS = 5_000;
const POLL_MS = 50;

/** Hold it for work that takes time (a request): it's kept fresh meanwhile. Rejects when another holds it for longer than `waitMs`. */
export async function withLock<T>(file: string, waitMs: number, work: () => Promise<T>): Promise<T> {
  const until = Date.now() + waitMs;
  let release = take(file);
  while (!release) {
    if (Date.now() >= until) throw new Error('Another Beluga on this computer is busy with it.');
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    release = take(file);
  }
  const fresh = setInterval(() => touch(file), FRESH_MS);
  fresh.unref();
  try {
    return await work();
  } finally {
    clearInterval(fresh);
    release();
  }
}

/** Hold it for a moment's work on a file. Others do the same, so the wait is short. */
export function withLockNow<T>(file: string, waitMs: number, work: () => T): T {
  const until = Date.now() + waitMs;
  let release = take(file);
  while (!release) {
    if (Date.now() >= until) throw new Error('Another Beluga on this computer is busy with it.');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    release = take(file);
  }
  try {
    return work();
  } finally {
    release();
  }
}

/** The lock, as how to give it back; undefined while another has it. */
function take(file: string): (() => void) | undefined {
  mkdirSync(path.dirname(file), { recursive: true });
  const mine = `${process.pid} ${randomUUID()}`;
  if (!write(file, mine)) {
    const theirs = read(file);
    if (theirs === undefined || !isLeft(file, theirs)) return undefined;
    dropLeft(file, theirs);
    if (!write(file, mine)) return undefined;
  }
  return () => {
    if (read(file) === mine) rmSync(file, { force: true });
  };
}

function write(file: string, text: string): boolean {
  try {
    writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (err) {
    // Windows answers EPERM or EBUSY while the last holder's file goes away.
    if (['EEXIST', 'EPERM', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) return false;
    throw err;
  }
}

function isLeft(file: string, text: string): boolean {
  const pid = Number(text.split(' ')[0]);
  // Empty: its holder is about to write it, or ended right there. Its age says which.
  if (pid && !isAlive(pid)) return true;
  try {
    return Date.now() - statSync(file).mtimeMs > STALE_MS;
  } catch {
    return false;
  }
}

/** Take a left lock away, and only that one: another Beluga may have replaced it since. */
function dropLeft(file: string, text: string): void {
  const aside = `${file}.${process.pid}.${randomUUID()}`;
  try {
    renameSync(file, aside);
  } catch {
    return;
  }
  try {
    if (read(aside) !== text) linkSync(aside, file);
  } catch {
    // Taken again meanwhile.
  } finally {
    rmSync(aside, { force: true });
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function touch(file: string): void {
  try {
    const now = new Date();
    utimesSync(file, now, now);
  } catch {
    // Gone.
  }
}

function read(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}
