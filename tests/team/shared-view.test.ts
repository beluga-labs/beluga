import { describe, expect, it } from 'vitest';
import type { SharedPlan } from '../../src/core/team/model.js';
import { sharedPlanView } from '../../src/core/team/shared-view.js';

const shared: SharedPlan = {
  owner: 'peer-ata',
  ownerName: 'ata',
  id: 'plan-1',
  projectId: 'pk',
  title: 'Rate limits',
  rev: 3,
  status: 'active',
  reviews: [],
  updatedAt: 1000,
  body: {
    title: 'Rate limits',
    goal: 'Stop abuse of the API',
    milestones: [
      { id: 'm1', title: 'Limiter', criteria: ['429 after 100 calls'], tasks: [{ id: 'mw', title: 'Middleware', acceptance: [], blockedBy: [], issueId: 'their-issue' }] },
      { id: 'm2', title: 'Dashboard', criteria: [], tasks: [{ id: 'ui', title: 'Usage page', acceptance: [], blockedBy: ['mw'] }] },
    ],
  },
};

describe('sharedPlanView', () => {
  it('draws a teammate’s plan as written: every milestone and task, nothing running, nothing to start', () => {
    const view = sharedPlanView(shared);
    expect(view.milestones.map((m) => m.milestone.title)).toEqual(['Limiter', 'Dashboard']);
    expect(view.total).toBe(2);
    expect(view.milestones.flatMap((m) => m.tasks.map((t) => t.state))).toEqual(['draft', 'draft']);
    expect(view.milestones[1]?.tasks[0]?.waitsOn).toEqual(['mw']);
    expect(view.ready).toEqual([]);
    expect(view.active).toEqual([]);
    // Their board stays on their Mac: no board task is linked here.
    expect(view.milestones[0]?.tasks[0]?.issue).toBeUndefined();
  });

  it('is never passable from here', () => {
    const view = sharedPlanView(shared);
    expect(view.plan.body).toBeUndefined();
    expect(view.plan.draft).toBe(shared.body);
  });
});
