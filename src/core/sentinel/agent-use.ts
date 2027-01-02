import type { Access, RunSummary, Step, StepRun } from './model.js';

/**
 * Whether a whale asks an agent on every run, or checks with plain code first (docs/sentinel.md §1,
 * "Only when"), and whether a run did. Browser-safe and pure; model.ts uses it, so it takes only types.
 */

const AGENT_KINDS: ReadonlySet<Step['kind']> = new Set(['claude', 'merge', 'chat', 'friend']);
/** A step that ran (also one still going, or that failed). */
const ran = (st: Pick<StepRun, 'state' | 'startedAt'>): boolean => st.startedAt !== undefined && st.state !== 'waiting' && st.state !== 'skipped';

/** Whether any step of a run asked an agent; undefined: it did nothing at all, or its steps aren't known anymore. */
export function usedAgent(run: Pick<RunSummary, 'steps'>, steps: readonly Step[]): boolean | undefined {
  const did = run.steps.filter(ran);
  if (!did.length) return undefined;
  const kinds = did.map((st) => steps.find((x) => x.id === st.id)?.kind);
  if (did.some((st, i) => st.ranWith !== undefined || st.channel !== undefined || (kinds[i] !== undefined && AGENT_KINDS.has(kinds[i]!)))) return true;
  return kinds.includes(undefined) ? undefined : false;
}

/** "Used an agent" or "No agent". */
export const agentWords = (used: boolean | undefined): string | undefined => (used === undefined ? undefined : used ? 'Used an agent' : 'No agent');

/** The variable with the file a script writes to say there is nothing to do (runner.ts). */
export const STOP_VARIABLE = 'WHALE_STOP';
const canStop = (st: Step): boolean => st.kind === 'script' && `${st.command}\n${st.code ?? ''}`.includes(STOP_VARIABLE);

/** The step whose condition decides about this one: itself, or the last one before it that has one. */
export const gateOf = (steps: readonly Step[], at: number): Step | undefined => steps.slice(0, at + 1).reverse().find((st) => st.only);

/** A whale that checks first ends quietly by itself, so one that breaks must be heard however it tells you. */
export const checksFirst = (s: { readonly steps: readonly Step[] }): boolean => s.steps.some((st) => st.only !== undefined || canStop(st));

/** Whether a step runs on every run: nothing before it could say there is no need. */
const everyRun = (steps: readonly Step[], at: number): boolean => !gateOf(steps, at) && !steps.slice(0, at).some(canStop);

/** Whether an agent step runs on every run. */
export const asksEveryRun = (steps: readonly Step[]): boolean => steps.some((st, i) => st.kind === 'claude' && everyRun(steps, i));

/** A whale that only watches: it may only look, and no step of it asks an agent on every run. A new one doesn't think by itself. */
export const onlyWatches = (s: { readonly access: Access; readonly steps: readonly Step[] }): boolean => s.access === 'look' && s.steps.length > 0 && !s.steps.some((st, i) => AGENT_KINDS.has(st.kind) && everyRun(s.steps, i));
