import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { boardOf } from '../src/core/board/model.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { allTasks } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { planningBrief } from '../src/core/plans/prompt.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { PLANS_API } from '../src/ipc/plans-api.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-1182: one plan across several projects. BLG-1183: a plan's task names the project it runs in. */

const ws = (id: string, projectId: string, name: string, kind: 'chat' | 'worktree'): Workspace =>
  ({ id, projectId, name, path: `/code/${projectId}/${name}`, kind, projectRoot: `/code/${projectId}`, branch: `b/${name}`, createdAt: 0, external: false, askOnly: kind === 'chat' }) as unknown as Workspace;
const project = (id: string, name: string): Project => ({ id, name, root: `/code/${id}`, base: 'main', workspaces: [] });

const tick = async (n = 6): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

export function setup() {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api'), project('web', 'bob-web'), project('app', 'bob-app')] });
  const made: Array<{ projectId: string; name: string; base?: string }> = [];
  let n = 0;
  const add = (w: Workspace): void => store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === w.projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
  const controller = {
    onWorktree: () => () => undefined,
    newWorktree: async (projectId: string, name: string, opts: { base?: string } = {}) => {
      made.push({ projectId, name, ...(opts.base ? { base: opts.base } : {}) });
      const w = ws(`w${++n}`, projectId, name, 'worktree');
      add(w);
      return w;
    },
    newChat: async (projectId: string, title: string) => {
      const w = ws(`c${++n}`, projectId, title, 'chat');
      add(w);
      return w;
    },
    renameChat: async () => undefined,
    archive: async () => true,
    manager: { setAgent: () => undefined, find: (id: string) => store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id) },
  } as unknown as WorkspaceController;
  const asked: Array<{ prompt: string; channel: string }> = [];
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null, saveDelayMs: 0 });
  const work = new PlansWork({ store, plans, board: boardWork, controller, askClaude: (prompt, channel) => void asked.push({ prompt, channel }), intend: () => undefined, delayMs: 0, git: null });
  return { store, plans, work, made, asked, boardWork };
}

const BODY = (projects: { api?: string; web?: string } = {}): BodyInput => ({
  title: 'Sign in with passkeys',
  goal: 'Passkeys across the API and the web app',
  milestones: [
    {
      id: 'm1',
      title: 'Passkeys end to end',
      criteria: ['A passkey signs you in on the web'],
      tasks: [
        { id: 'server', title: 'WebAuthn endpoints', ...(projects.api ? { project: projects.api } : {}) },
        { id: 'client', title: 'Passkey button', ...(projects.web ? { project: projects.web } : {}) },
      ],
    },
  ],
});

async function drafted(body: BodyInput) {
  const t = setup();
  const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys' });
  const said = t.work.forRun(plan.home, 'p-me')!.tools!.write(body);
  return { ...t, plan, said };
}

describe('a plan task names its project (BLG-1183)', () => {
  it('by name: kept as the project’s id; the plan’s own project is left out', async () => {
    const t = await drafted(BODY({ api: 'bob-api', web: 'BOB-WEB' }));
    const tasks = allTasks(t.plans.need(t.plan.id).draft);
    expect(tasks.find((x) => x.task.id === 'client')!.task.project).toBe('web');
    expect(tasks.find((x) => x.task.id === 'server')!.task.project).toBeUndefined();
  });

  it('a project that isn’t here is refused, naming the ones that are', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys' });
    expect(() => t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ web: 'bob-ios' }))).toThrow(/no project “bob-ios”.*bob-api, bob-web, bob-app/);
  });

  it('approved: the task sits on the plan’s board and runs in its own project', async () => {
    const t = await drafted(BODY({ web: 'bob-web' }));
    t.work.approve(t.plan.id);
    const issues = t.store.getState().board.issues;
    const client = issues.find((i) => i.title === 'Passkey button')!;
    const server = issues.find((i) => i.title === 'WebAuthn endpoints')!;
    expect(client.projectId).toBe('web');
    expect(boardOf(client)).toBe('api');
    expect(server.projectId).toBe('api');
    expect(client.key.split('-')[0]).toBe(server.key.split('-')[0]);
  });

  it('your edit moves a task to another project and back (plans.edit takes a name or null)', async () => {
    const t = await drafted(BODY());
    t.work.edit(t.plan.id, [{ op: 'update_task', id: 'client', patch: { project: 'bob-web' } }]);
    expect(allTasks(t.plans.need(t.plan.id).draft).find((x) => x.task.id === 'client')!.task.project).toBe('web');
    t.work.edit(t.plan.id, [{ op: 'update_task', id: 'client', patch: { project: null } }]);
    expect(allTasks(t.plans.need(t.plan.id).draft).find((x) => x.task.id === 'client')!.task.project).toBeUndefined();
    expect(PLANS_API['plans.edit'].args.safeParse(['pl_1', [{ op: 'update_task', id: 'client', patch: { project: 'bob-web' } }]]).success).toBe(true);
  });

  it('a task not started yet that moves project runs in the new one (your change to an approved plan applies at once)', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys', autonomy: 'step' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY());
    t.work.approve(plan.id);
    t.work.edit(plan.id, [{ op: 'update_task', id: 'client', patch: { project: 'bob-web' } }]);
    await tick();
    const client = t.store.getState().board.issues.find((i) => i.title === 'Passkey button')!;
    expect(client.projectId).toBe('web');
  });

  it('the planner is told the user’s other projects, to read and to name', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys' });
    const brief = planningBrief(t.plans.need(plan.id), t.store.getState().board, '', t.store.getState().projects);
    expect(brief).toContain('- bob-web: /code/web');
    expect(brief).toContain('- bob-app: /code/app');
    expect(brief).not.toContain('- bob-api:');
    expect(planningBrief(t.plans.need(plan.id), t.store.getState().board, '')).not.toContain('other projects');
  });
});
