import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * What a program's page keeps with `localStorage`, where its frame has no storage of its own: in a browser and on the
 * phone its page has no origin (daemon/web-plugins.ts). Kept beside the plugin's other data, one file for each program
 * and project, so every browser of yours finds it, and it goes when the plugin's data does.
 */

/** As much as a browser gives one site. */
const MAX_CHARS = 5 * 1024 * 1024;
const MAX_KEY = 2000;

const fileOf = (dir: string, program: string, project: string | undefined): string => path.join(dir, `${createHash('sha256').update(`${program}/${project ?? ''}`).digest('hex').slice(0, 24)}.json`);

export function readFrameStore(dir: string, program: string, project?: string): Readonly<Record<string, string>> {
  try {
    const all = JSON.parse(readFileSync(fileOf(dir, program, project), 'utf8')) as unknown;
    return typeof all === 'object' && all !== null && !Array.isArray(all) ? Object.fromEntries(Object.entries(all).filter((x): x is [string, string] => typeof x[1] === 'string')) : {};
  } catch {
    return {};
  }
}

/** Some keys changed (null: gone); `clear`: all others went first. */
export function changeFrameStore(dir: string, program: string, project: string | undefined, change: { readonly clear?: boolean; readonly set: Readonly<Record<string, string | null>> }): void {
  const was = change.clear ? {} : readFrameStore(dir, program, project);
  const next = Object.fromEntries(Object.entries({ ...was, ...change.set }).filter(([k, v]) => v !== null && k.length <= MAX_KEY));
  const text = JSON.stringify(next);
  if (text.length > MAX_CHARS) throw new Error('This page keeps too much');
  const file = fileOf(dir, program, project);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}
