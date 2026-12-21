import type { GitReading } from './cleanup.js';

/**
 * Nothing left on a factory unless you keep it (BLG-1669). Work that ran there for you ends or
 * moves back: its worktree (and the scratch folder in it) is removed then, not after cleanup's days.
 * A worktree or a chat that moved away is removed at once (all of it went along, or it is Kept with why); one
 * that ended there (archived) only when git says nothing would be lost. Never one with changes not
 * committed or commits not pushed: it is marked Kept, with why, for its owner to look at or Remove.
 * What you asked to keep (run_on_place keep) is marked Kept too. Short-lived run_on_place worktrees
 * are run-there's own (removed when the command ends; swept at start: sweepShortLived).
 */

export interface ResidueItem {
  readonly id: string;
  readonly name: string;
  readonly owner: string;
  readonly archived: boolean;
  /** It moved to another computer (Move To, Continue On): `continuedOn`. */
  readonly movedAway: boolean;
  /** You asked to keep it (run_on_place keep, or Keep on its row). */
  readonly keepAsked: boolean;
  /** It runs or waits now. */
  readonly busy: boolean;
  /** A run_on_place copy still on the short-lived list. */
  readonly shortLived?: boolean;
  /** Its Kept mark now, if any (its why). */
  readonly keptWhy?: string;
  /** Read only when needed (an archived one that didn't move). */
  readonly git?: GitReading;
}

export interface ResiduePlan {
  readonly remove: readonly string[];
  /** Kept, with why: marked "Kept on <factory>" for its owner. */
  readonly keep: ReadonlyArray<{ readonly id: string; readonly owner: string; readonly name: string; readonly why: string }>;
}

export const KEPT_ASKED = 'you kept it';

/** Why it stays, from git; undefined: nothing would be lost. */
export function gitKeeps(git: GitReading | undefined): string | undefined {
  if (!git) return 'Beluga couldn’t read its git state';
  if (git.uncommitted) return 'it has changes not committed';
  if (git.unpushed) return 'it has commits not pushed';
  return undefined;
}

export function planResidue(items: readonly ResidueItem[]): ResiduePlan {
  const remove: string[] = [];
  const keep: Array<ResiduePlan['keep'][number]> = [];
  for (const it of items) {
    if (it.busy || it.shortLived) continue;
    if (it.keepAsked) {
      keep.push({ id: it.id, owner: it.owner, name: it.name, why: KEPT_ASKED });
      continue;
    }
    // Still at work there (not archived): it isn't left over.
    if (!it.archived) continue;
    if (it.movedAway) {
      // Files of it that could not move are only here now (BLG-1694).
      if (it.keptWhy) keep.push({ id: it.id, owner: it.owner, name: it.name, why: it.keptWhy });
      else remove.push(it.id);
      continue;
    }
    const why = gitKeeps(it.git);
    if (why) keep.push({ id: it.id, owner: it.owner, name: it.name, why });
    else remove.push(it.id);
  }
  return { remove, keep };
}

export interface ResiduePorts {
  readonly items: () => Promise<readonly ResidueItem[]>;
  /** Removed for good: its folder (scratch too) and its branch here. False: it refused. */
  readonly remove: (id: string) => Promise<boolean>;
  /** Mark it Kept, with why (undefined: not kept any more). */
  readonly markKept: (id: string, why: string | undefined) => void;
  /** Tell an owner what of theirs was kept, and why. */
  readonly tellOwner?: (owner: string, lines: readonly string[]) => void;
}

/** One sweep: remove what may go, mark what stays. → what it did. */
export async function runResidue(ports: ResiduePorts): Promise<{ readonly removed: readonly string[]; readonly kept: ResiduePlan['keep'] }> {
  const items = await ports.items();
  const plan = planResidue(items);
  const removed: string[] = [];
  for (const id of plan.remove) if (await ports.remove(id).catch(() => false)) removed.push(id);
  const told = new Map<string, string[]>();
  for (const k of plan.keep) {
    const was = items.find((i) => i.id === k.id)?.keptWhy;
    if (was === k.why) continue;
    ports.markKept(k.id, k.why);
    if (k.owner && k.why !== KEPT_ASKED) told.set(k.owner, [...(told.get(k.owner) ?? []), `${k.name}: ${k.why}`]);
  }
  for (const [owner, lines] of told) ports.tellOwner?.(owner, lines);
  return { removed, kept: plan.keep };
}
