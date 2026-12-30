import { describe, expect, it } from 'vitest';
import type { SubAgent } from '../src/core/store.js';
import { foldOf, timelineOf } from '../packages/mac/src/chat/steps/timeline.js';

const job = (id: string, over: Partial<SubAgent>): SubAgent => ({ id, title: id, steps: [], status: 'done', kind: 'background', startedAt: 1, ...over });

describe('which rows of a turn fold into "N steps"', () => {
  it('keeps running and stopped background commands in sight, and folds the ended ones', () => {
    const entries = timelineOf([], [job('ended', {}), job('stopped', { status: 'failed', stopped: true }), job('running', { status: 'running' })], () => undefined);
    const { older, shown } = foldOf(entries, 2, true);
    expect(older.map((e) => e.id)).toEqual(['sub:ended']);
    expect(shown.map((e) => e.id)).toEqual(['sub:stopped', 'sub:running']);
  });
});
