import type { BranchStepId } from '@beluga/core/branch-state.js';
import { type PlansState, planForHome, planTitle } from '@beluga/core/plans/model.js';

/**
 * Steps that ship a worktree's branch (merge it, land it on main, open its pull request). While the
 * worktree is the home of a plan that isn't done, they wait for the plan: its milestones run in
 * other worktrees, so its own agent is often idle and Merge would look ready too early.
 */
const SHIP_STEPS: ReadonlySet<BranchStepId> = new Set<BranchStepId>(['merge_pr', 'merge_auto', 'merge_admin', 'merge', 'merge_push', 'land', 'push_main', 'pr', 'pr_draft', 'pr_claude', 'pr_custom', 'pr_original', 'pr_own', 'mark_ready']);

export const shipsBranch = (id: BranchStepId): boolean => SHIP_STEPS.has(id);

/** The worktree's plan, while it isn't done (a draft or running): its title, else undefined. */
export function unfinishedPlanOf(plans: PlansState, wsId: string): string | undefined {
  const plan = planForHome(plans, `ws:${wsId}`);
  if (!plan || plan.status === 'done' || plan.shipped) return undefined;
  return planTitle(plan);
}
