import { appendFile, chmod, lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { refusedEnvPath, sendableEnvFiles } from '../../machines/env-send.js';
import { parseDotenv } from '../../workspaces/env.js';
import { MAX_TEAM_ENV_BYTES, MAX_TEAM_ENV_FILES, MAX_TEAM_ENV_KEYS, teamKeyOk, teamValueOk } from '../../shared/team-env.js';

/**
 * A teamed project's .env files on disk, for teammates (env-share.ts, BLG-1071): read key by key,
 * and the keys a teammate sent written in, never over anything that's there.
 *
 * Only files a Mac sends to your own computers (machines/env-send.ts: env files, never keys,
 * certificates or credential folders), less direnv's `.envrc`: direnv runs it as a shell script,
 * so a teammate's would be their code running on your Mac.
 */

/** A project-relative path a teammate's keys may come from or go to. */
export function teamPathOk(rel: string): boolean {
  if (refusedEnvPath(rel)) return false;
  return path.posix.basename(rel) !== '.envrc';
}

/** `dir` is `top` or inside it. */
const inside = (top: string, dir: string): boolean => dir === top || dir.startsWith(top + path.sep);

/** A value that's the first line of one spread over several (a quoted key block): it can't go whole. */
function cutShort(raw: string): boolean {
  const q = raw[0];
  if (q !== '"' && q !== "'" && q !== '`') return false;
  return raw.length < 2 || !raw.trimEnd().endsWith(q);
}

/** Each env file a teammate may hear of → its keys and their values as written (quotes and all). */
export async function readTeamEnv(root: string, home = path.join(os.homedir(), '.beluga')): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  if (!existsSync(root)) return out;
  const top = await realpath(root);
  const beluga = await realpath(home).catch(() => home);
  for (const rel of (await sendableEnvFiles(root)).filter(teamPathOk).slice(0, MAX_TEAM_ENV_FILES)) {
    const file = path.join(root, rel);
    try {
      const st = await lstat(file);
      if (!st.isFile() || st.size > MAX_TEAM_ENV_BYTES) continue;
      const real = await realpath(file);
      if (!inside(top, path.dirname(real)) || inside(beluga, real)) continue;
      const vars = new Map<string, string>();
      for (const [key, raw] of parseDotenv(await readFile(file, 'utf8'))) {
        if (vars.size >= MAX_TEAM_ENV_KEYS) break;
        if (teamKeyOk(key) && teamValueOk(raw) && !cutShort(raw)) vars.set(key, raw);
      }
      out.set(rel, vars);
    } catch {
      // gone since it was listed
    }
  }
  return out;
}

/** The nearest folder of `dir`'s that exists (itself, or a parent). */
function nearestThere(dir: string): string {
  let at = dir;
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  return at;
}

/**
 * Write a teammate's keys into one env file of the project: a new file (0600) with them, or the
 * file that's there with those it lacks added at its end. A key the file has stays as it is; a
 * refused path or key, a link, or a folder leading out of the project gets nothing. → the keys written.
 */
export async function writeTeamKeys(root: string, rel: string, vars: Readonly<Record<string, string>>, from: string, now = new Date()): Promise<string[]> {
  if (!teamPathOk(rel) || !existsSync(root)) return [];
  const top = await realpath(root);
  const target = path.join(top, rel);
  if (!inside(top, await realpath(nearestThere(path.dirname(target))))) return [];
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  if (!inside(top, await realpath(path.dirname(target)))) return [];
  const st = await lstat(target).catch(() => undefined);
  if (st && !st.isFile()) return [];
  const text = st ? await readFile(target, 'utf8') : '';
  const have = parseDotenv(text);
  const keys = Object.keys(vars)
    .filter((k) => teamKeyOk(k) && typeof vars[k] === 'string' && teamValueOk(vars[k]!) && !have.has(k))
    .sort()
    .slice(0, MAX_TEAM_ENV_KEYS);
  if (!keys.length) return [];
  // A name of the teammate's own choosing goes in a comment: one line, nothing that ends it.
  const who = from.replace(/[\r\n\0]/g, ' ').slice(0, 80);
  const lines = `# From ${who} through Beluga, ${now.toISOString().slice(0, 10)}\n${keys.map((k) => `${k}=${vars[k]}`).join('\n')}\n`;
  if (st) {
    await appendFile(target, `${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${lines}`);
    return keys;
  }
  // 'wx': never over a file (or a link) made meanwhile.
  const handle = await open(target, 'wx', 0o600).catch(() => undefined);
  if (!handle) return [];
  try {
    await handle.writeFile(lines);
  } finally {
    await handle.close();
  }
  await chmod(target, 0o600);
  return keys;
}
