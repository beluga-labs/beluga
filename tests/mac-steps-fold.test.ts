import { describe, expect, it } from 'vitest';
import type { SubAgent } from '../src/core/store.js';
import type { StepSummary } from '../src/shared/steps.js';
import { failedIn, foldOf, timelineOf } from '../packages/mac/src/chat/steps/timeline.js';

const job = (id: string, over: Partial<SubAgent>): SubAgent => ({ id, title: id, steps: [], status: 'done', kind: 'background', startedAt: 1, ...over });

describe('which rows of a turn fold into "N steps"', () => {
  it('keeps running and stopped background commands in sight, and folds the ended ones', () => {
    const entries = timelineOf([], [job('ended', {}), job('stopped', { status: 'failed', stopped: true }), job('running', { status: 'running' })], () => undefined);
    const { older, shown } = foldOf(entries, 2, true);
    expect(older.map((e) => e.id)).toEqual(['sub:ended']);
    expect(shown.map((e) => e.id)).toEqual(['sub:stopped', 'sub:running']);
  });

  it('folds failed steps like finished ones, counts them, and never folds a running one', () => {
    const step = (id: string, startedAt: number, status: StepSummary['status']): StepSummary => ({ id, kind: 'tool', title: id, status, startedAt });
    const entries = timelineOf([step('a', 1, 'done'), step('b', 2, 'error'), step('c', 3, 'error'), step('d', 4, 'done'), step('e', 5, 'error'), step('f', 6, 'running')], [], () => undefined);
    const { older, shown } = foldOf(entries, 2, true);
    expect(older.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(failedIn(older)).toBe(2);
    expect(shown.map((e) => e.id)).toEqual(['d', 'e', 'f']);
  });
});
