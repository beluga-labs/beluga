// Relative paths (not @beluga/…) so the unit tests at the repo root can load this model too.
import type { LogItem, PlanMark } from '../../../../src/core/store.js';

/** A plan you answered, kept in the chat (core/questions.ts): drawn as a plan block (PlanBlock.tsx). */
export type PlanItem = Extract<LogItem, { type: 'system' }> & {
  readonly plan: PlanMark;
};

export const isPlanItem = (l: LogItem): l is PlanItem => l.type === 'system' && Boolean((l as { plan?: PlanMark }).plan);
