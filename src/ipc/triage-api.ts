import { z } from 'zod';

/** Each chat's category for you (see api.ts, core/triage). Browser-safe: zod only. */

const channel = z.string().min(1).max(200);
const at = z.number().int().nonnegative();

/** Where a chat sat before a settle or snooze (core/triage/model.ts TriagePlace): what Undo puts back. */
const place = z
  .object({
    settled: z.object({ at, why: z.enum(['you', 'pr_merged', 'merged_here', 'idle']), pr: z.number().int().optional() }).strict().optional(),
    snoozed: z.object({ at, until: at, seen: z.array(z.string().max(200)).max(500).readonly() }).strict().optional(),
    backAt: at.optional(),
    holdIdle: z.literal(true).optional(),
    mergedHere: z.literal(true).optional(),
  })
  .strip();

export const TRIAGE_API = {
  // Refused while the chat's turn runs, unless it's snoozed.
  'triage.settle': { args: z.tuple([channel]) },
  'triage.unsettle': { args: z.tuple([channel]) },
  // Until when (ms); a time in the past is refused.
  'triage.snooze': { args: z.tuple([channel, z.number().int().positive()]) },
  'triage.wake': { args: z.tuple([channel]) },
  // Undo of a settle or snooze: the chat sits where it was (null or left out: it had no record).
  'triage.restore': { args: z.tuple([channel, place.nullish()]) },
  'triage.setAutoSettle': { args: z.tuple([channel, z.boolean()]) },
} as const;
