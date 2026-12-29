import { createHash } from 'node:crypto';
import { z } from 'zod';
import { repoTag } from './account.js';
import { type Incoming, type SharedTask, canon, isPresence } from './crdt.js';
import { shared } from './history.js';
import { FieldSchema, fieldValue, taskId } from './protocol.js';

/**
 * A repository's board between your own computers (BLG-1901), with or without a team-up: the store
 * `own-board-<tag>` (net/mesh/account-sync.ts), kept by board-sync.ts. It carries what the team's
 * copy has, and what no teammate ever gets: private tasks, and what is archived.
 *
 * Those live in a copy of their own (`own-board.json`), a record per task with these fields:
 * - `private`: only you see it. The task's words are then in this record, and never in the team's
 *   copy, so nothing sent to a teammate (or to a computer of yours on an older Beluga, which would
 *   pass it on) can have them.
 * - `archived`: when it went to the Archive (null: it's on the board).
 * - `gone`: when it was deleted or made private. With `archived` it says what was put away before
 *   a team-up, which new teammates don't get.
 *
 * An item is one task whole, both records in it, so a task made private never shows as deleted on
 * the way. `h:<address>` says which computers keep this store (one of them settles number clashes).
 */

export const ownBoardStoreName = (repo: string): string => `own-board-${repoTag(repo)}`;

const when = z.number().int().min(0).nullable();
const OWN_VALUES: Readonly<Record<string, z.ZodType>> = { private: z.boolean(), archived: when, gone: when };

// Another computer of yours wrote these from its own board: the shape is checked, not who may write what (a line that was turned down would be asked for forever).
const Line = z.object({ id: z.string().min(1).max(60), at: z.number(), by: z.object({ kind: z.enum(['person', 'claude', 'beluga']) }).passthrough(), kind: z.string().max(40), text: z.string() }).passthrough();
const Task = z.object({
  id: taskId,
  fields: z.record(z.string().max(80), FieldSchema),
  acts: z.array(Line).max(400),
  drop: z.array(z.string().max(60)).max(400).optional(),
  born: z.object({ at: z.number(), by: Line.shape.by, origin: z.string().max(40) }).optional(),
});
const Item = z.object({ k: z.literal('b'), t: Task.optional(), o: Task.optional() });
const Here = z.object({ k: z.literal('h'), d: z.string().min(1).max(128) });

export interface OwnItem {
  readonly id: string;
  readonly team?: Incoming;
  readonly own?: Incoming;
}

/** A task as another computer of yours sent it, with only the values each field may hold. */
export function readOwnItem(raw: unknown): OwnItem | undefined {
  const parsed = Item.safeParse(raw);
  if (!parsed.success) return undefined;
  const { t, o } = parsed.data;
  const id = t?.id ?? o?.id;
  if (!id || (t && o && t.id !== o.id)) return undefined;
  const checked = (x: z.infer<typeof Task>, own: boolean): Incoming => ({
    ...x,
    fields: Object.fromEntries(
      Object.entries(x.fields).filter(([name, f]) => {
        if (isPresence(name) && name.slice(8) !== f.a) return false;
        return ((own ? OWN_VALUES[name] : undefined) ?? fieldValue(name))?.safeParse(f.v).success ?? false;
      }),
    ),
  }) as unknown as Incoming;
  return { id, ...(t ? { team: checked(t, false) } : {}), ...(o ? { own: checked(o, true) } : {}) };
}

/** The address of a computer of yours that keeps this board too. */
export const readKeeper = (raw: unknown): string | undefined => Here.safeParse(raw).data?.d;

/** A task as it goes to your other computers. */
export const sent = (t: SharedTask): Incoming => ({ id: t.id, fields: t.fields, acts: t.acts.filter(shared), ...(t.gone?.length ? { drop: t.gone } : {}), ...(t.born ? { born: t.born } : {}) });

/** A task's version between your own computers: every field (its value too: two of yours can stamp one alike) and the lines. */
export function storeVersion(...records: ReadonlyArray<SharedTask | undefined>): string {
  const parts = records.map((t) => (t ? { f: t.fields, a: t.acts.filter(shared).map((a) => a.id).sort(), g: [...(t.gone ?? [])].sort() } : null));
  return createHash('sha256').update(canon(parts.length === 1 ? parts[0] : parts)).digest('base64url').slice(0, 16);
}

/** Only you see it. */
export const isPrivateHere = (own: SharedTask | undefined): boolean => own?.fields.private?.v === true;

/**
 * Put away before the team-up of `since`: a task archived or deleted by then. What a teamed board
 * sends leaves it out. Every computer of yours works this out the same.
 */
export function putAwayBefore(since: number, task: SharedTask | undefined, own: SharedTask | undefined): boolean {
  const archived = own?.fields.archived?.v;
  return (typeof archived === 'number' && archived < since) || goneBefore(since, task, own);
}

/** Deleted, or made private, before `since` (someone who joined then never had it, and gets none of its words). */
export function goneBefore(since: number, task: SharedTask | undefined, own: SharedTask | undefined): boolean {
  const gone = own?.fields.gone?.v;
  return task?.fields.deleted?.v === true && typeof gone === 'number' && gone < since;
}
