import type { Sentinel } from '../core/sentinel/model.js';
import { askedByOf } from '../shared/asked-by.js';
import type { Access } from '../shared/factory.js';

/**
 * Whose a sentinel on a factory is, and what the others may do with it (docs/factory.md, Sentinels).
 * It runs on its owner's sign-in there, so only its owner changes it, runs it or reads what it ran:
 * a teammate who could edit its prompt would use that sign-in. An admin may only stop it. Shared
 * (`claimed`), the team sees its reports and numbers through `sentinel.syncList`, never its insides.
 * Pure: the daemon asks it for each member's call.
 */

/** A sentinel as the rule reads it: its owner's peer id ('' the factory's own). */
export interface OwnedSentinel {
  readonly id: string;
  readonly owner: string;
  readonly access: Access;
}

/** Calls that name no sentinel of someone's, or answer each member only with what they may see. */
const FOR_ALL: ReadonlySet<string> = new Set(['sentinel.create', 'sentinel.recipes', 'sentinel.forChat', 'sentinel.syncList', 'sentinel.syncRuns', 'sentinel.syncMetric', 'sentinel.moveReceive', 'sentinel.moveLand', 'sentinel.moveChunk']);
/** Calls whose first argument is a run's id; the rest name a sentinel. Never one for the other: a sentinel can be named like a run. */
export const NAMES_A_RUN: ReadonlySet<string> = new Set(['sentinel.stop', 'sentinel.runGet', 'sentinel.runDelete', 'sentinel.decide', 'sentinel.runFile', 'sentinel.runFileOpen']);
/** The factory's own settings and its one Sentinel chat. */
const FOR_ADMINS: ReadonlySet<string> = new Set(['sentinel.setRunAtOnce', 'sentinel.chatNew', 'sentinel.chatOpen', 'sentinel.chatClear', 'sentinel.chatDelete']);

export const SENTINEL_NOT_HERE = 'That sentinel isn’t on this factory.';
export const SENTINEL_NOT_YOURS = 'That is another member’s sentinel: it runs on their account, so only they change it or run it. An admin can pause or delete it.';

/** Why `peer` may not make this `sentinel.*` call; undefined: they may. `target`: the sentinel its first argument names (itself or one of its runs). */
export function sentinelRefuses(c: { readonly method: string; readonly args: readonly unknown[]; readonly peer: string; readonly admin: boolean }, target: OwnedSentinel | undefined): string | undefined {
  if (FOR_ALL.has(c.method)) return undefined;
  if (FOR_ADMINS.has(c.method)) return c.admin ? undefined : 'Only an admin of this factory can do that.';
  if (!target) return SENTINEL_NOT_HERE;
  if (target.owner === c.peer) return undefined;
  if (c.admin && (!target.owner || c.method === 'sentinel.stop' || c.method === 'sentinel.remove' || (c.method === 'sentinel.pause' && c.args[1] === true))) return undefined;
  return target.access === 'private' && !c.admin ? SENTINEL_NOT_HERE : SENTINEL_NOT_YOURS;
}

/** The member a sentinel belongs to ('' none: this computer's own, or the factory's). */
export const memberOf = (s: Pick<Sentinel, 'askedBy'>): string => {
  const by = askedByOf(s.askedBy);
  return by?.kind === 'member' ? by.id : '';
};

/** Two sentinels of one person: only then may one start the other, or read what it found. */
export const sameOwner = (a: Pick<Sentinel, 'askedBy'>, b: Pick<Sentinel, 'askedBy'>): boolean => memberOf(a) === memberOf(b);
