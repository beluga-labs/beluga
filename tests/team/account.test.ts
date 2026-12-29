import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Board } from '../../src/core/board/board.js';
import { generateIdentity, saveIdentity } from '../../src/net/crypto.js';
import { TeamAccount } from '../../src/core/team/account.js';
import { TeamBoardSync } from '../../src/core/team/board-sync.js';
import { TeamContext } from '../../src/core/team/context-share.js';
import { linkHash } from '../../src/core/team/env-book.js';
import { TeamEnv } from '../../src/core/team/env-share.js';
import { TeamPlans } from '../../src/core/team/plan-share.js';
import { TeamBoards } from '../../src/core/team/service.js';
import type { TeamMsg } from '../../src/core/team/protocol.js';
import { waitFor } from '../helpers.js';
import { API, Computer, FRIEND, FRIEND2, FriendMac, Home, WEB, YOU, me, repoOf, storeWith } from './own-computers.js';

/**
 * Team-ups on every computer of yours (BLG-1484): each runs its own team service, and your
 * account's team state (links, offers, the roster, each repository's board) stays the same on all
 * of them, with no hub.
 */

describe('team-ups on every computer of yours (BLG-1484)', () => {
  it('two computers’ links, offers and roster merge to the same, whatever order and however often', () => {
    let t = 1_000;
    const host = () => ({ dir: null, now: () => (t += 1), changed: () => undefined, taken: () => undefined });
    const x = new TeamAccount(host());
    const y = new TeamAccount(host());
    // Each made its own changes while apart; some at the very same moment.
    x.putLink({ id: 'tl_one111111', peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since: 1 });
    const two = y.putLink({ id: 'tl_two222222', peerId: FRIEND2, repo: API, label: 'acme/api', theirProject: 'api', since: 2 });
    x.putLink({ ...two, theirProject: 'renamed' });
    y.dropLink('tl_two222222');
    x.putOffer({ peerId: FRIEND, repo: WEB, state: 'asked', at: 5, link: 'tl_web333333' });
    y.putOffer({ peerId: FRIEND, repo: WEB, state: 'found', at: 5, dismissed: true });
    x.putMember(API, { peerId: YOU, name: 'Kay', since: 1, on: true, at: 7 });
    y.putMember(API, { peerId: YOU, name: 'Kay on the laptop', since: 1, on: true, at: 7 });
    y.putMember(API, { peerId: FRIEND, name: 'Ata', since: 1, on: false, at: 9 });
    const everything = (a: TeamAccount): unknown[] => a.store().items([...a.store().versions().keys()]);
    const fromX = everything(x);
    const fromY = everything(y);
    x.take([...fromY].reverse());
    y.take(fromX);
    // Again, and in pieces: nothing changes.
    y.take(fromX.slice(0, 2));
    x.take(fromY);
    // A roster comes with a team-up both have: compared again once it's there (as the store does).
    x.take(everything(y));
    y.take(everything(x));
    expect([...x.store().versions()].sort()).toEqual([...y.store().versions()].sort());
    // A link left on one stays gone; the same moment's lines settle the same way on both.
    expect(x.links.has('tl_two222222')).toBe(false);
    expect(x.gone.has('tl_two222222')).toBe(true);
    expect(x.rosters.of(API)[YOU]?.name).toBe(y.rosters.of(API)[YOU]?.name);
    expect(x.rosters.of(API)[FRIEND]?.on).toBe(false);
    expect(x.offer(FRIEND, WEB)).toEqual(y.offer(FRIEND, WEB));
  });

  it('a hub-era teams.json: each computer keeps the team-ups of its own projects and learns the rest; a friend’s message finds the computer with the project', async () => {
    // Written by computer mA while it was the hub: its own project p1, and mB's project p2.
    const dirA = mkdtempSync(path.join(tmpdir(), 'team-a-'));
    writeFileSync(
      path.join(dirA, 'teams.json'),
      JSON.stringify({
        at: 'mA',
        links: [
          { id: 'tl_api111111', peerId: FRIEND, projectId: 'p1', machine: 'mA', theirProject: 'their-api', since: 1 },
          { id: 'tl_web222222', peerId: FRIEND, projectId: 'p2', machine: 'mB', theirProject: 'their-web', since: 2 },
        ],
        offers: [{ peerId: FRIEND2, projectId: 'mB:p2', state: 'asked', at: 3, link: 'tl_ask333333' }],
      }),
    );
    writeFileSync(
      path.join(dirA, 'team-roster.json'),
      JSON.stringify({
        rosters: {
          p1: [{ peerId: YOU, name: 'Kay', since: 1, on: true, at: 1 }, { peerId: FRIEND, name: 'Ata', since: 1, on: true, at: 1 }],
          'mB:p2': [{ peerId: YOU, name: 'Kay', since: 2, on: true, at: 2 }, { peerId: FRIEND, name: 'Ata', since: 2, on: true, at: 2 }, { peerId: 'h'.repeat(32), name: 'Lea', since: 4, on: true, at: 4 }],
        },
      }),
    );
    const home = new Home();
    const a = new Computer('a'.repeat(64), home);
    const b = new Computer('b'.repeat(64), home);
    const storeA = storeWith([{ id: 'p1', name: 'api' }]);
    const storeB = storeWith([{ id: 'p2', name: 'web' }]);
    const teamA = new TeamBoards({ store: storeA, mesh: a, dir: dirA, repoOf: repoOf(storeA), here: () => 'mA' });
    const teamB = new TeamBoards({ store: storeB, mesh: b, dir: mkdtempSync(path.join(tmpdir(), 'team-b-')), repoOf: repoOf(storeB), here: () => 'mB' });
    await teamA.start();
    await teamB.start();
    home.link(a, b);

    // Each computer works on its own project's team-up; the other's is the account's on both.
    await waitFor(() => teamB.allLinks().some((l) => l.id === 'tl_web222222' && l.projectId === 'p2' && l.repo === WEB));
    expect(teamA.allLinks()).toEqual([expect.objectContaining({ id: 'tl_api111111', projectId: 'p1', repo: API })]);
    // The roster and the invite on its way moved to the repository, and reached the computer that has it.
    await waitFor(() => storeB.getState().team.teams['p2']?.mates.some((m) => m.name === 'Lea'));
    await waitFor(() => storeB.getState().team.offers.some((o) => o.peerId === FRIEND2 && o.projectId === 'p2' && o.state === 'asked'));
    expect(storeA.getState().team.teams['p1']?.mates.map((m) => m.peerId)).toEqual([FRIEND]);
    // Written in this version's shape now.
    expect(JSON.parse(readFileSync(path.join(dirA, 'teams.json'), 'utf8')).v).toBe(2);

    // The friend's Mac reaches you on A, which hasn't the project: B takes the message, and it's acknowledged.
    await waitFor(() => teamA.account.links.get('tl_web222222')?.repo === WEB);
    const ata = new FriendMac();
    ata.lands = a;
    a.friend = ata;
    b.friend = ata;
    const storeF = storeWith([]);
    const friend = new TeamBoards({ store: storeF, mesh: ata, dir: null, repoOf: async () => undefined });
    const got = { a: [] as string[], b: [] as string[], friend: [] as string[] };
    const recorder = (into: string[]) => ({ receive: (_from: string, m: TeamMsg) => (m.k === 'context' ? (into.push(m.text), true) : false) });
    teamA.use(recorder(got.a));
    teamB.use(recorder(got.b));
    friend.use(recorder(got.friend));
    await friend.start();
    friend.send(YOU, { k: 'context', link: 'tl_web222222', text: 'from Ata', by: 'Ata', at: 1 });
    await waitFor(() => got.b.length && !friend.courier.pending(YOU, (m) => m.k === 'context'));
    // B's answer goes out from B; Ata's ack lands on A, and still clears B's outbox.
    teamB.send(FRIEND, { k: 'context', link: 'tl_web222222', text: 'from B', by: 'Kay', at: 2 });
    await waitFor(() => got.friend.length && !teamB.courier.pending(FRIEND, (m) => m.k === 'context'));
    expect(got).toEqual({ a: [], b: ['from Ata'], friend: ['from B'] });
    friend.stop();
    teamA.stop();
    teamB.stop();
  });

  it('one repository on two of your computers is one board: tasks both ways, you’re on a task while either is, and one of them settles a number clash', async () => {
    const home = new Home();
    const a = new Computer('a'.repeat(64), home);
    const b = new Computer('b'.repeat(64), home);
    const liveA = new Set<string>();
    const mac = async (c: Computer, projectId: string, live: Set<string>) => {
      const store = storeWith([{ id: projectId, name: 'api' }]);
      const board = new Board({ store, dir: null, projectName: () => 'api' });
      const team = new TeamBoards({ store, mesh: c, dir: null, repoOf: repoOf(store) });
      const sync = new TeamBoardSync(team, { board, live: (id) => live.has(id), dir: null });
      team.use(sync);
      await team.start();
      return { store, board, team, sync };
    };
    const ma = await mac(a, 'pa', liveA);
    const mb = await mac(b, 'pb', new Set());
    home.link(a, b);
    // A team-up made on a computer of yours arrives with the account's state.
    ma.team.account.take([{ k: 'l', l: { id: 'tl_api111111', peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since: 1, rev: 1 } }]);
    await waitFor(() => ma.team.teamed('pa') && mb.team.teamed('pb'));

    const t1 = ma.board.create({ projectId: 'pa', title: 'Rate limits' }, me);
    await waitFor(() => mb.board.get(t1.id));
    const t2 = mb.board.create({ projectId: 'pb', title: 'Login bug' }, me);
    await waitFor(() => ma.board.get(t2.id));
    expect([mb.board.get(t1.id)!.number, ma.board.get(t2.id)!.number]).toEqual([1, 2]);

    // Working on it on A, and B changes the task: you're still on it, on both.
    liveA.add('ws-a');
    ma.board.linkWorktree(t1.id, 'ws-a', { name: 'rate-limits' }, me);
    const working = (m: typeof ma): unknown => m.sync.shared(t1.id)?.fields[`working.${YOU}`]?.v;
    await waitFor(() => working(mb) === true);
    mb.board.update(t1.id, { priority: 'high' }, me);
    await waitFor(() => ma.board.get(t1.id)?.priority === 'high');
    expect([working(ma), working(mb)]).toEqual([true, true]);

    // Apart, each makes a task with the same next number; together again, exactly one of them settles it.
    expect(ma.team.settlesNumbers('pa')).not.toBe(mb.team.settlesNumbers('pb'));
    home.unlink(a, b);
    const t3 = ma.board.create({ projectId: 'pa', title: 'Made on A' }, me);
    const t4 = mb.board.create({ projectId: 'pb', title: 'Made on B' }, me);
    expect(t3.number).toBe(t4.number);
    home.link(a, b);
    const numbers = (m: typeof ma): number[] => [t1, t2, t3, t4].map((t) => m.board.get(t.id)?.number ?? 0);
    await waitFor(() => numbers(ma).every((n) => n > 0) && new Set(numbers(ma)).size === 4 && numbers(ma).join() === numbers(mb).join());
    ma.team.stop();
    mb.team.stop();
  });
  it('an id another computer of yours had before it joined your account is never a teammate here either (BLG-1489)', async () => {
    // B was someone else's Mac (old) before it joined your account; A teamed up with that id back then.
    const dirB = mkdtempSync(path.join(tmpdir(), 'team-b-'));
    const old = generateIdentity();
    saveIdentity(path.join(dirB, 'identity-before-enrol.json'), old);
    const dirA = mkdtempSync(path.join(tmpdir(), 'team-a-'));
    const link = (id: string, peerId: string) => ({ id, peerId, repo: API, label: 'acme/api', theirProject: 'api', since: 1, rev: 1 });
    writeFileSync(path.join(dirA, 'teams.json'), JSON.stringify({ v: 2, links: [link('tl_fri111111', FRIEND), link('tl_old222222', old.peerId)], gone: [], offers: [], devices: {}, pins: {} }));
    const line = (peerId: string, name: string) => ({ peerId, name, since: 1, on: true, at: 1 });
    writeFileSync(path.join(dirA, 'team-roster.json'), JSON.stringify({ v: 2, rosters: { [API]: [line(YOU, 'Kay'), line(FRIEND, 'Ata'), line(old.peerId, 'Theo')] } }));
    const home = new Home();
    const a = new Computer('a'.repeat(64), home);
    const b = new Computer('b'.repeat(64), home);
    a.isFriend = (p) => p === FRIEND || p === old.peerId;
    const storeA = storeWith([{ id: 'p1', name: 'api' }]);
    const storeB = storeWith([{ id: 'p2', name: 'web' }]);
    const teamA = new TeamBoards({ store: storeA, mesh: a, dir: dirA, repoOf: repoOf(storeA) });
    const teamB = new TeamBoards({ store: storeB, mesh: b, dir: dirB, repoOf: repoOf(storeB) });
    await teamA.start();
    await teamB.start();
    const mates = () => storeA.getState().team.teams['p1']?.mates.map((m) => m.peerId).sort();
    await waitFor(() => mates()?.length === 2);
    expect(mates()).toEqual([FRIEND, old.peerId].sort());

    // Linked: B says its ids with its repositories, and A drops the old one from the team, its link and its roster.
    home.link(a, b);
    await waitFor(() => mates()?.length === 1);
    expect(mates()).toEqual([FRIEND]);
    expect(teamA.allLinks().map((l) => l.peerId)).toEqual([FRIEND]);
    expect(Object.keys(teamA.rosters.of(API)).sort()).toEqual([YOU, FRIEND].sort());
    teamA.stop();
    teamB.stop();
  });

  it('what a teammate shares reaches every computer of yours, and so does taking it back (BLG-1910)', async () => {
    const LINK = 'tl_api111111';
    const home = new Home();
    const a = new Computer('a'.repeat(64), home);
    const b = new Computer('b'.repeat(64), home);
    const mac = async (c: Computer, projectId: string) => {
      const store = storeWith([{ id: projectId, name: 'api' }]);
      const board = new Board({ store, dir: null, projectName: () => 'api' });
      const team = new TeamBoards({ store, mesh: c, dir: null, repoOf: repoOf(store) });
      const plans = new TeamPlans(team, { edit: () => undefined, dir: null });
      const env = new TeamEnv(team, { root: () => '/tmp/api', projectName: () => 'api', kept: { vars: () => ({}), add: () => 0 }, dir: null, read: async () => new Map([['.env', new Map([['KEY', 'v1']])]]) });
      for (const part of [plans, new TeamContext(team, board), env]) team.use(part);
      await team.start();
      const shown = () => store.getState().team.plans.map((p) => [p.title, p.projectId]);
      return { store, board, team, plans, shown, env };
    };
    const ma = await mac(a, 'pa');
    const mb = await mac(b, 'pb');
    home.link(a, b);
    ma.team.account.take([{ k: 'l', l: { id: LINK, peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since: 1, rev: 1 } }]);
    await waitFor(() => ma.team.teamed('pa') && mb.team.teamed('pb'));
    const ata = new FriendMac();
    ata.lands = a;
    a.friend = ata;
    let n = 0;
    const say = (m: TeamMsg): boolean => ata.sendTeam('', { f: `frame${String(n++).padStart(6, '0')}`, m });
    const plan = { id: 'plan-1', title: 'Launch', body: { title: 'Launch', goal: 'Ship', milestones: [] }, rev: 1, status: 'draft' as const, reviews: [] };
    say({ k: 'plan', link: LINK, plan });
    say({ k: 'context', link: LINK, text: 'An API', by: 'Ata', at: 50 });
    say({ k: 'env_state', link: LINK, files: [{ path: '.env', keys: [{ k: 'KEY', h: linkHash(LINK, 'v1'), l: 0, a: '', at: 0 }] }] });
    await waitFor(() => mb.shown().length && mb.board.state().projects.pb?.context?.text === 'An API' && mb.store.getState().team.envSync?.['pb']?.[0]?.state === 'same');
    // On each computer it's about that computer's own project.
    expect([ma.shown(), mb.shown()]).toEqual([[['Launch', 'pa']], [['Launch', 'pb']]]);

    // While B is away: the context changes here, and the plan is no longer shared.
    home.unlink(a, b);
    ma.board.setContext('pa', 'An API, v2', 'Kay');
    say({ k: 'plan_gone', link: LINK, id: 'plan-1' });
    await waitFor(() => !ma.shown().length);
    expect(mb.shown()).toHaveLength(1);
    home.link(a, b);
    await waitFor(() => !mb.shown().length && mb.board.state().projects.pb?.context?.text === 'An API, v2');
    expect(ma.shown()).toEqual([]);

    // Heard by the other one first: a plan only B has yet is taken back through A.
    home.unlink(a, b);
    a.friend = undefined;
    b.friend = ata;
    ata.lands = b;
    say({ k: 'plan', link: LINK, plan: { ...plan, id: 'plan-2' } });
    await waitFor(() => mb.shown().length);
    a.friend = ata;
    ata.lands = a;
    say({ k: 'plan_gone', link: LINK, id: 'plan-2' });
    // It can comment meanwhile: that doesn't share it again.
    await waitFor(() => ma.plans.isGone(FRIEND, 'plan-2'));
    mb.plans.review(FRIEND, 'plan-2', { kind: 'comment', text: 'Nice' });
    home.link(a, b);
    await waitFor(() => !mb.shown().length);
    expect(ma.shown()).toEqual([]);
    for (const m of [ma, mb]) m.team.stop();
  });

  it('a teammate’s identity moved: their tasks, shared plans and waiting messages follow, and an old word about them doesn’t bring them back (BLG-1911)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'team-move-'));
    writeFileSync(path.join(dir, 'teams.json'), JSON.stringify({ v: 2, links: [{ id: 'tl_api111111', peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since: 1, rev: 1 }, { id: 'tl_lea222222', peerId: 'h'.repeat(32), repo: API, label: 'acme/api', theirProject: 'api', since: 1, rev: 1 }], gone: [], offers: [], devices: {}, pins: {} }));
    writeFileSync(path.join(dir, 'team-board.json'), JSON.stringify({ seq: 0, clocks: {}, tasks: { pa: [] } }));
    writeFileSync(path.join(dir, 'team-plans.json'), JSON.stringify({ shares: [{ planId: 'mine', peers: [FRIEND], reviews: [] }], received: [{ owner: FRIEND, ownerName: 'Ata', id: 'p1', projectId: 'pa', title: 'Launch', body: { title: 'Launch', goal: '', milestones: [] }, rev: 1, status: 'draft', reviews: [], updatedAt: 1 }] }));
    const c = new Computer('a'.repeat(64), new Home());
    c.isFriend = () => true;
    const store = storeWith([{ id: 'pa', name: 'api' }]);
    const board = new Board({ store, dir: null, projectName: () => 'api' });
    const team = new TeamBoards({ store, mesh: c, dir, repoOf: repoOf(store) });
    team.use(new TeamBoardSync(team, { board, live: () => false, dir }));
    team.use(new TeamPlans(team, { edit: () => undefined, dir }));
    await team.start();
    const task = board.create({ projectId: 'pa', title: 'Rate limits' }, me);
    board.update(task.id, { assignee: { kind: 'person', id: FRIEND, name: 'Ata' } }, me);
    const lines = board.get(task.id)!.activity.length;
    const waits = (p: string): number => team.courier.waitingFor(() => true).filter((w) => w.to === p).length;
    const before = waits(FRIEND);
    expect(before).toBeGreaterThan(0);

    team.movePeer(FRIEND, FRIEND2);
    expect(waits(FRIEND)).toBe(0);
    expect(waits(FRIEND2)).toBeGreaterThanOrEqual(before);
    expect(board.get(task.id)!.assignee).toEqual({ kind: 'person', id: FRIEND2, name: 'Ata' });
    // Nobody changed the task: its history says nothing.
    expect(board.get(task.id)!.activity).toHaveLength(lines);
    expect(store.getState().team.plans.map((p) => p.owner)).toEqual([FRIEND2]);
    expect(store.getState().team.planShares.mine?.peers).toEqual([FRIEND2]);

    // Lea didn't hear of the move, and still names the old id.
    c.emit('team', 'h'.repeat(32), { f: 'frame-roster-01', m: { k: 'roster', link: 'tl_lea222222', members: [{ peerId: FRIEND, name: 'Ata', since: 1, on: true, at: Date.now() }] } });
    expect(store.getState().team.teams.pa?.mates.map((m) => m.peerId).sort()).toEqual([FRIEND2, 'h'.repeat(32)].sort());
    // Told again at the next start: nothing more happens.
    const task2 = board.get(task.id);
    team.movePeer(FRIEND, FRIEND2);
    expect(board.get(task.id)).toEqual(task2);
    team.stop();
  });
});
