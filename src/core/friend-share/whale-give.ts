import { createHash } from 'node:crypto';
import { teamKeyOk, teamValueOk } from '../../shared/team-env.js';
import { type WhaleDef, type WhaleNeeds, variablesLacked, whaleNeeds } from '../sentinel/whale-def.js';
import { databaseNames, databaseUrl, isDatabaseName } from '../views/database-url.js';

/**
 * The variables of a whale you share, on their way to the friend (whales.ts): which ones it needs, which of
 * them you have, and which a friend's computer may take. By name; a value is only looked at, never kept. Pure.
 */

type Vars = Readonly<Record<string, string>>;

/** One value may be this much of a frame; more go in the next. */
export const GIVES_BYTES = 100_000;
export const GIVES_MOST = 60;
/** What a friend's computer calls a database it lacks, whatever the variable is called at home. */
const DATABASE = 'DATABASE_URL';

/** The names it lacks where these variables are. */
export function lackedIn(needs: WhaleNeeds, vars: Vars): string[] {
  const names = variablesLacked(needs, (n) => vars[n] !== undefined);
  return needs.database && !names.includes(DATABASE) && 'problem' in databaseUrl(vars) ? [...names, DATABASE] : names;
}

/** What it still lacks at a friend's once these came. */
export function lackedAfter(def: WhaleDef, comes: readonly string[]): string[] {
  const needs = whaleNeeds(def);
  const names = variablesLacked(needs, (n) => comes.includes(n));
  return needs.database && !names.includes(DATABASE) && !comes.some(isDatabaseName) ? [...names, DATABASE] : names;
}

/** A variable of this name is one the whale uses. */
export const usesIt = (def: WhaleDef, name: string): boolean => {
  const needs = whaleNeeds(def);
  return teamKeyOk(name) && (needs.variables.includes(name) || (needs.database && isDatabaseName(name)));
};

/** Of the variables here, the ones the whale uses and that can go to someone else. */
export function givable(def: WhaleDef, vars: Vars): string[] {
  const needs = whaleNeeds(def);
  const names = [...needs.variables, ...(needs.database ? databaseNames(vars) : [])];
  return [...new Set(names)].filter((n) => teamKeyOk(n) && Boolean(vars[n]) && teamValueOk(vars[n]!)).sort();
}

/** Of these, the ones that would help a computer that says it lacks `lacks`. */
export const helps = (def: WhaleDef, names: readonly string[], lacks: readonly string[]): string[] => {
  const needs = whaleNeeds(def);
  return names.filter((n) => lacks.includes(n) || (needs.database && isDatabaseName(n) && lacks.includes(DATABASE)));
};

/** A value's mark: whether the one here is still the one that came. */
export const markOf = (value: string): string => createHash('sha256').update(value).digest('base64url').slice(0, 22);
