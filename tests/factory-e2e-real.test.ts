import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SocketClient } from '../src/ipc/socket-client.js';
import type { Project } from '../src/workspaces/types.js';
import { localSpeaker } from '../src/shared/agent-label.js';
import type { FactoryView } from '../src/shared/factory.js';
import { type FakeModelServer, fakeModelServer } from './fake-model-server.js';
import { type Factory, type Member, door, factoryLog, guidedFactory, memberDaemon, originRepo, poll, startNet, stopNet } from './factory-e2e-real.js';

/**
 * The whole factory flow for real (BLG-1653): a headless factory set up with the guided
 * `beluga factory setup`, a fake OpenAI-compatible model server on its loopback, and a member whose
 * Beluga has no computers of its own. Real daemons, a local DHT, the app's own calls. It runs in a
 * Linux container: scripts/linux-test.sh --factory-e2e (FACTORY_E2E_REAL=1).
 */

const real = process.env.FACTORY_E2E_REAL === '1';
const MODEL = 'qwen3-fake-coder';

describe.skipIf(!real)('a real headless factory and a member with no computers', { retry: 0 }, () => {
  let model: FakeModelServer;
  let factory: Factory;
  let mia: Member;
  let fid = '';
  let there: SocketClient;
  let repo: ReturnType<typeof originRepo>;
  let factoryProject = '';
  let myProject = '';
  let chat = '';
  let runnerId = '';
  let taskKey = '';
  let taskWorktree = '';
  const mine = (): readonly Project[] => mia.client.store.getDomain().projects as readonly Project[];
  const lucebox = async (m: Member = mia): Promise<FactoryView> => ((await m.client.call('factory.list')) as FactoryView[]).find((f) => f.id === fid)!;
  const projectsThere = (): readonly Project[] => there.store.getDomain().projects as readonly Project[];
  const itemIds = async (m: Member = mia): Promise<string[]> => ((await lucebox(m)).items ?? []).map((i) => i.item.id);

  beforeAll(async () => {
    await startNet();
    // On a common port, so the factory finds it by itself.
    model = await fakeModelServer({ models: [MODEL], port: 8000 });
  }, 60_000);
  afterAll(async () => {
    await stopNet();
    await model?.close();
  }, 60_000);

  it('guided setup: the factory runs and prints an invite', async () => {
    factory = await guidedFactory('Lucebox');
    expect(factory.printed).toContain('This computer is the factory Lucebox now');
    expect(factory.printed).toContain('It works once');
    expect(factory.printed).toMatch(/answers as Lucebox/);
  }, 180_000);

  it('join: the member joins with the invite and sees the factory', async () => {
    mia = await memberDaemon('Mia');
    // A Beluga that just started may not see the factory on the network yet: try again, as a person would.
    const tries: string[] = [];
    const joined = await poll(async () => {
      const r = (await mia.client.call('factory.join', factory.link)) as { ok: boolean; error?: string };
      if (r.error) tries.push(r.error);
      return r.ok ? r : undefined;
    }, 90_000, 3000).catch((err: unknown) => {
      throw new Error(`${String(err)}\n${tries.join('\n')}\n── factory log:\n${factoryLog(factory)}\n── Mia's log:\n${mia.log()}`);
    });
    expect(joined.ok).toBe(true);
    process.stdout.write(`joined after ${tries.length} refusals\n`);
    const view = await poll(async () => ((await mia.client.call('factory.list')) as FactoryView[]).find((f) => f.name === 'Lucebox'));
    fid = view.id;
    expect(view.you.role).toBe('admin');
    expect(fid).toBeTruthy();
  }, 120_000);

  it('run: a chat on the factory, in the team’s project there', async () => {
    repo = originRepo();
    there = await door(mia, fid);
    // Mia is its first member, so its admin: she adds the team's repo there.
    await mia.client.call('factory.setup.addProject', fid, repo.origin);
    const project = await poll(async () => projectsThere().find((p) => p.name === 'team-app'), 120_000);
    factoryProject = project.id;
    // And on her own Mac: the same repo, found by its origin.
    const added = (await mia.client.call('projects.add', repo.clone(mkdtempSync(path.join(os.tmpdir(), 'mia-code-'))))) as { project?: { id: string } };
    myProject = added.project!.id;
    expect(myProject).toBeTruthy();
  }, 180_000);

  it('local model: the factory’s model shows as “Lucebox · <model>”, and the first message uses it', async () => {
    const runner = await poll(async () => (await lucebox()).runners?.find((r) => r.kind === 'local' && r.model === MODEL), 60_000);
    expect(runner.label).toBe(localSpeaker('Lucebox', MODEL));
    expect(runner.label).toMatch(/^Lucebox · /);
    const before = model.seen.length;
    const ws = (await there.call('workspaces.startChat', factoryProject, 'Say pong.', null, { runsWith: { kind: 'factory', id: runner.id } })) as { id: string };
    chat = ws.id;
    runnerId = runner.id;
    expect(chat).toMatch(/^chat-/);
    const asked = await poll(async () => model.seen.slice(before).find((r) => r.path.endsWith('/chat/completions') && r.model === MODEL), 180_000, 1000);
    expect(asked.model).toBe(MODEL);
    // The model's own key (none here) and no runner key ever reach it from a member.
    expect(model.seen.slice(before).every((r) => r.model === MODEL)).toBe(true);
    // Who it is: the member, by her own peer id on the factory (never her Mac's id).
    const view = await lucebox();
    const item = await poll(async () => (await lucebox()).items?.find((i) => i.item.id === chat));
    expect(item.owned?.owner).toBe(view.you.peerId);
  }, 240_000);

  it('board task: a task of mine starts on the factory, as me', async () => {
    const task = (await mia.client.call('board.create', { projectId: myProject, title: 'Tidy the README' })) as { key: string };
    taskKey = task.key;
    await mia.client.call('board.start', taskKey, { claude: false, place: 'Lucebox', runsWith: { kind: 'factory', id: runnerId } });
    const ws = await poll(async () => projectsThere().find((p) => p.id === factoryProject)?.workspaces.find((w) => !w.archived && w.kind === 'worktree' && w.id !== chat), 120_000);
    taskWorktree = ws.id;
    const item = await poll(async () => (await lucebox()).items?.find((i) => i.item.id === taskWorktree));
    expect(item.owned?.owner).toBe((await lucebox()).you.peerId);
  }, 180_000);

  it('run_on_place: my worktree’s command runs on the factory and its report comes back', async () => {
    const wt = (await mia.client.call('workspaces.newWorktree', myProject, 'try-report')) as string;
    const r = (await mia.client.call('factory.runThere', fid, wt, 'sh report.sh', { artifacts: ['out/report.txt'] })) as { ok: boolean; exitCode: number; output: string; artifacts?: Array<{ path: string; data: string }> };
    expect(r).toMatchObject({ ok: true, exitCode: 0 });
    expect(r.output).toContain('tests passed');
    const report = r.artifacts?.find((a) => a.path === 'out/report.txt');
    expect(Buffer.from(report!.data, 'base64').toString()).toMatch(/^ran on .+ as /);
  }, 180_000);

  it('move: the task’s worktree comes here, then goes back to the factory', async () => {
    await mia.client.call('board.moveTo', taskKey, 'here');
    const here = await poll(async () => mine().find((p) => p.id === myProject)?.workspaces.find((w) => !w.archived && w.kind === 'worktree' && w.name !== 'try-report'), 120_000);
    // Gone from the factory's list of work as it arrived here.
    await poll(async () => !(await itemIds()).includes(taskWorktree), 30_000);
    await mia.client.call('board.moveTo', taskKey, 'Lucebox');
    const back = await poll(async () => projectsThere().find((p) => p.id === factoryProject)?.workspaces.find((w) => !w.archived && w.kind === 'worktree' && w.id !== taskWorktree && w.id !== chat), 120_000);
    taskWorktree = back.id;
    expect(mine().find((p) => p.id === myProject)?.workspaces.find((w) => w.id === here.id)?.archived ?? true).toBe(true);
  }, 300_000);
});
