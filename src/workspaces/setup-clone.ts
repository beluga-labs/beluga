import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Reused, ReuseResult } from './dep-reuse.js';

/**
 * A new worktree's setup once its dependencies were reused (BLG-366, BLG-1065: dep-reuse.ts).
 * pnpm, yarn and bun check a node_modules they find against their lockfile and finish at once, so
 * their installs run as they are. `npm ci` would throw it away and install it all again: a package
 * whose node_modules was reused from a checkout that installed exactly its lockfile runs its own
 * install scripts instead (what npm would have run for it), and nothing else.
 */

/** One `npm ci` / `npm install` step, optionally in a sub-package (`--prefix packages/mac`). */
const NPM_INSTALL = /^npm\s+(?:ci|install|i)(?:\s+--prefix(?:=|\s+)(\S+))?$/;
/** What a package runs when it's installed itself (a copy skips them, so they're run after it). */
const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepare'] as const;

const read = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

type Packages = Record<string, { version?: string; optional?: boolean; devOptional?: boolean; link?: boolean }>;
const packagesOf = (text: string | undefined): Packages | undefined => {
  try {
    return text ? ((JSON.parse(text) as { packages?: Packages }).packages ?? undefined) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Whether `dir`'s node_modules holds what its lockfile says (npm's own record of what it installed,
 * node_modules/.package-lock.json, against package-lock.json): everything installed is as locked,
 * and nothing locked is missing but what's optional (another platform's builds).
 */
export function installedAsLocked(dir: string, lock = read(path.join(dir, 'package-lock.json'))): boolean {
  const want = packagesOf(lock);
  const have = packagesOf(read(path.join(dir, 'node_modules', '.package-lock.json')));
  if (!want || !have) return false;
  for (const [key, pkg] of Object.entries(have)) if (want[key]?.version !== pkg.version) return false;
  for (const [key, pkg] of Object.entries(want)) if (key && !pkg.optional && !pkg.devOptional && !(key in have)) return false;
  return true;
}

const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
const norm = (rel: string): string => path.posix.normalize(rel.replace(/\\/g, '/')).replace(/^\.\/?$|^\.\//, '').replace(/\/$/, '');

/** The setup to run in `dir` now that `reused` is in place; undefined when it runs as it is. */
export function setupAfterReuse(command: string, dir: string, reused: readonly Reused[]): string | undefined {
  const npm = new Set(reused.filter((r) => r.kind === 'node' && r.manager === 'npm').map((r) => norm(r.at)));
  if (!npm.size) return undefined;
  let changed = false;
  const steps = command.split('&&').map((raw) => {
    const step = raw.trim();
    const m = NPM_INSTALL.exec(step);
    if (!m || !npm.has(norm(m[1] ?? '.'))) return step;
    changed = true;
    const scripts = (JSON.parse(read(path.join(dir, m[1] ?? '.', 'package.json')) ?? '{}') as { scripts?: Record<string, string> }).scripts ?? {};
    const prefix = m[1] ? ` --prefix ${m[1]}` : '';
    const run = LIFECYCLE.filter((s) => scripts[s]).map((s) => `npm run ${s}${prefix}`);
    return run.length ? run.join(' && ') : 'true';
  });
  return changed ? steps.join(' && ') : undefined;
}

/** "the main folder", "fix-login": where something came from, in words. */
export type SourceName = (checkout: string) => string;

/** One line per thing reused (and per thing that couldn't be), echoed before the setup runs. */
export function reuseBanner(result: ReuseResult, name: SourceName): string | undefined {
  const lines = [
    ...result.reused.map((r) => `Reused ${r.folders.join(', ')} from ${name(r.from)} (same ${r.because}): nothing to download`),
    ...result.passed,
  ];
  return lines.length ? lines.map((l) => `echo ${q(l)}`).join(' && ') : undefined;
}
