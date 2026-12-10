import { afterEach, describe, expect, it } from 'vitest';
import type { Board } from '../../src/core/board/board.js';
import type { IssueFields, Provider, RemoteIssue } from '../../src/core/board/sync/provider.js';
import { TaskSync } from '../../src/core/board/sync/sync.js';
import { TeamBoardSync } from '../../src/core/team/board-sync.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type PartsFor, type TeamMac, personOf, teamMac } from './helpers.js';

/**
 * Linear on a team board that more than one teammate syncs: every issue there is one task on every
 * Mac, and a task made here goes to Linear once, whoever's Mac sends it.
 */

const KEY = `lin_api_${'a'.repeat(40)}`;

/** One Linear team in memory, shared by every Mac's sync (as the real one is). */
class SharedLinear implements Provider {
  readonly kind = 'linear' as const;
  readonly issues = new Map<string, RemoteIssue>();
  creates = 0;
  private n = 0;
  private t = 1_000;

  add(fields: Partial<RemoteIssue> & { title: string }): RemoteIssue {
    const id = `r${++this.n}`;
    const issue: RemoteIssue = { id, key: `ENG-${this.n}`, url: `https://linear.app/acme/issue/ENG-${this.n}`, description: '', status: 'todo', priority: 'none', labels: [], updatedAt: ++this.t, ...fields };
    this.issues.set(id, issue);
    return issue;
  }

  async teams() {
    return { workspace: 'Acme', teams: [{ id: 't1', key: 'ENG', name: 'Engineering' }] };
  }

  async changed(_team: string, since: number | undefined) {
    return [...this.issues.values()].filter((i) => since === undefined || i.updatedAt > since).sort((a, b) => a.updatedAt - b.updatedAt);
  }

  async create(_team: string, f: IssueFields) {
    this.creates++;
    return this.add({ ...f, title: f.title });
  }

  async update(_team: string, id: string, f: Partial<IssueFields>) {
    const next = { ...this.issues.get(id)!, ...f, updatedAt: ++this.t } as RemoteIssue;
    this.issues.set(id, next);
    return next;
  }
}

let net: Crowd | undefined;
const macs: TeamMac[] = [];
const syncs = new Map<string, TaskSync>();
let linear = new SharedLinear();

afterEach(async () => {
  for (const s of syncs.values()) s.stop();
  syncs.clear();
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
  linear = new SharedLinear();
});

/** Each Mac: its team board, and its own sync with the one Linear team (a second's wait before sending a claimed task). */
const withTracker: PartsFor = ({ team, board, store, name }) => {
  const teamSync = new TeamBoardSync(team, { board, live: () => false, dir: null });
  const sync = new TaskSync({ store, board, file: null, provider: () => linear, soonMs: 1_000 });
  sync.useTeam(teamSync);
  syncs.set(name, sync);
  return [teamSync];
};

async function teamUp(a: TeamMac, pa: string, b: TeamMac, pb: string): Promise<void> {
  await settle(() => a.store.getState().team.offers.find((o) => o.peerId === b.id && o.projectId === pa) && b.store.getState().team.offers.find((o) => o.peerId === a.id && o.projectId === pb));
  a.team.answer(b.id, pa, true);
  await settle(() => b.store.getState().team.offers.find((o) => o.peerId === a.id && o.state === 'invited'));
  b.team.answer(a.id, pb, true);
  await settle(() => a.store.getState().team.teams[pa]?.mates.some((m) => m.peerId === b.id) && b.store.getState().team.teams[pb]?.mates.some((m) => m.peerId === a.id));
}

const live = (board: Board, projectId: string) => board.list().filter((i) => i.projectId === projectId);
const linkedTo = (board: Board, projectId: string) => live(board, projectId).map((i) => i.link?.id).filter(Boolean).sort();
const connect = (name: string, projectId: string) => syncs.get(name)!.connect(projectId, { provider: 'linear', key: KEY, teamId: 't1', auto: false });

async function twoMacs(): Promise<{ ata: TeamMac; kay: TeamMac }> {
  net = await crowd();
  const ata = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], withTracker);
  const kay = await teamMac(net, 'kay', [{ id: 'pk', name: 'acme-api', repo: 'acme/api' }], withTracker);
  macs.push(ata, kay);
  await befriend(ata.person, kay.person);
  await teamUp(ata, 'pa', kay, 'pk');
  return { ata, kay };
}

describe('Linear on a team board, synced from more than one Mac', () => {
  it('a teammate connecting later links the tasks already there instead of bringing every issue in again', async () => {
    linear.add({ title: 'Fix login' });
    linear.add({ title: 'Rate limits' });
    linear.add({ title: 'Docs' });
    const { ata, kay } = await twoMacs();

    await connect('ata', 'pa');
    await syncs.get('ata')!.settled();
    expect(linkedTo(ata.board, 'pa')).toEqual(['r1', 'r2', 'r3']);
    // Kay's Mac has them too, linked, before Kay connects (the task page shows ENG-1).
    await settle(() => linkedTo(kay.board, 'pk').length === 3);

    await connect('kay', 'pk');
    await syncs.get('kay')!.settled();
    expect(live(kay.board, 'pk')).toHaveLength(3);
    expect(linkedTo(kay.board, 'pk')).toEqual(['r1', 'r2', 'r3']);
    // Called what Linear calls them, on both Macs (BLG-1082).
    for (const [m, p] of [[ata, 'pa'], [kay, 'pk']] as const) expect(live(m.board, p).every((i) => i.key === i.link?.key)).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(live(ata.board, 'pa')).toHaveLength(3);
    expect(linear.creates).toBe(0);
  });

  it('a task made on a team board goes to Linear once, even when both Macs sync at the same moment', async () => {
    const { ata, kay } = await twoMacs();
    await connect('ata', 'pa');
    await connect('kay', 'pk');
    await Promise.all([syncs.get('ata')!.settled(), syncs.get('kay')!.settled()]);

    const t = ata.board.create({ projectId: 'pa', title: 'Webhooks' }, personOf(ata));
    await settle(() => kay.board.get(t.id));
    // Both sync before either has heard the other: each claims it, the team settles on one claim, and only that Mac sends it.
    await Promise.all([syncs.get('ata')!.sync('pa'), syncs.get('kay')!.sync('pk')]);
    await settle(() => ata.board.get(t.id)?.link && kay.board.get(t.id)?.link);
    // Long enough for a second send, were there going to be one.
    await new Promise((r) => setTimeout(r, 2_500));
    await Promise.all([syncs.get('ata')!.settled(), syncs.get('kay')!.settled()]);
    expect(linear.creates).toBe(1);
    expect(linear.issues.size).toBe(1);
    expect(ata.board.get(t.id)!.link!.id).toBe(kay.board.get(t.id)!.link!.id);
    expect(live(ata.board, 'pa')).toHaveLength(1);
    expect(live(kay.board, 'pk')).toHaveLength(1);
  }, 20_000);

  it('an issue both Macs brought over at once settles into one task on both', async () => {
    const { ata, kay } = await twoMacs();
    await connect('ata', 'pa');
    await connect('kay', 'pk');
    await Promise.all([syncs.get('ata')!.settled(), syncs.get('kay')!.settled()]);

    linear.add({ title: 'Made in Linear' });
    await Promise.all([syncs.get('ata')!.sync('pa'), syncs.get('kay')!.sync('pk')]);
    const one = (b: Board, p: string) => (live(b, p).length === 1 ? live(b, p)[0]!.id : undefined);
    await settle(() => one(ata.board, 'pa') && one(ata.board, 'pa') === one(kay.board, 'pk'));
    const [a] = live(ata.board, 'pa');
    const [k] = live(kay.board, 'pk');
    expect(a!.id).toBe(k!.id);
    expect(a!.link?.id).toBe('r1');
    expect(linear.creates).toBe(0);
  }, 20_000);
});
