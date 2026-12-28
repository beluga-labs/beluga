import { execFile, spawnSync } from 'node:child_process';

/**
 * Every process that a server started, however deep, also one that left its process group (a browser
 * that a server opened does). Not on Windows, where taskkill finds them by itself.
 */

export interface Relative {
  readonly pid: number;
  /** When it started: a number is given again once its process is gone. */
  readonly since: string;
}

const ARGS = ['-A', '-o', 'pid=,ppid=,lstart='];
const HERE = process.platform !== 'win32';
const MS = 2_000;
const MAX = 8 * 1024 * 1024;

export async function familyOf(pid: number): Promise<readonly Relative[]> {
  return HERE ? under(await listed(), pid) : [];
}

/** The same, while nothing else can run (Beluga ends). */
export function familyNow(pid: number): readonly Relative[] {
  return HERE ? under(spawnSync('ps', ARGS, { timeout: MS, maxBuffer: MAX, encoding: 'utf8' }).stdout ?? '', pid) : [];
}

/** End those that still run. */
export async function endFamily(family: readonly Relative[]): Promise<void> {
  if (!family.length) return;
  const running = new Map(rowsOf(await listed()).map((r) => [r.pid, r.since]));
  kill(family.filter((r) => running.get(r.pid) === r.since));
}

export function kill(family: readonly Relative[]): void {
  for (const { pid } of family) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

const listed = (): Promise<string> => new Promise((resolve) => execFile('ps', ARGS, { timeout: MS, maxBuffer: MAX }, (err, out) => resolve(err ? '' : out)));

function rowsOf(text: string): Array<Relative & { readonly parent: number }> {
  return [...text.matchAll(/^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/gm)].map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), since: m[3]! }));
}

function under(text: string, pid: number): Relative[] {
  const children = new Map<number, Relative[]>();
  for (const { parent, ...r } of rowsOf(text)) children.set(parent, [...(children.get(parent) ?? []), r]);
  const out: Relative[] = [];
  for (const queue = [pid]; queue.length; ) for (const r of children.get(queue.shift()!) ?? []) if (!out.some((o) => o.pid === r.pid)) (out.push(r), queue.push(r.pid));
  return out;
}
