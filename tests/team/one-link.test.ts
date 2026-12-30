import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Board } from '../../src/core/board/board.js';
import { type AcctLink, TeamAccount } from '../../src/core/team/account.js';
import { TeamBoardSync } from '../../src/core/team/board-sync.js';
import { linkHash } from '../../src/core/team/env-book.js';
import { TeamEnv } from '../../src/core/team/env-share.js';
import type { TeamMsg } from '../../src/core/team/protocol.js';
import { TeamBoards } from '../../src/core/team/service.js';
import { waitFor } from '../helpers.js';
import { API, Computer, FRIEND, FRIEND2, FriendMac, Home, WEB, me, repoOf, storeWith } from './own-computers.js';

/** One team-up per person and repository, however many ids it was saved under. */

const A = 'tl_aaa111111';
const B = 'tl_bbb222222';
const link = (id: string, over: Partial<AcctLink> = {}): AcctLink => ({ id, peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since: 5, rev: 1, ...over });
const teamsFile = (links: readonly AcctLink[]): string => JSON.stringify({ v: 2, links, gone: [], offers: [], devices: {}, pins: {} });
const account = (): TeamAccount => {
  let t = 1_000;
  return new TeamAccount({ dir: null, now: () => (t += 1), changed: () => undefined, taken: () => undefined });
};
const ids = (a: TeamAccount): string[] => a.live().map((l) => l.id).sort();

describe('one link per person and repository', () => {
  it('every path that adds or changes a link keeps one, and another repository keeps its own', () => {
    // Another computer of yours made one too.
    const taken = account();
    taken.putLink(link(B));
    taken.take([{ k: 'l', l: link(A, { since: 2 }) }, { k: 'l', l: link('tl_web333333', { repo: WEB }) }]);
    expect(ids(taken)).toEqual([A, 'tl_web333333']);
    expect(taken.byId(B)).toMatchObject({ id: A, since: 2 });

    // A friend's identity moved to one you're a team with already.
    const moved = account();
    moved.putLink(link(A));
    moved.putLink(link(B, { peerId: FRIEND2 }));
    moved.movePeer(FRIEND2, FRIEND);
    expect(ids(moved)).toEqual([A]);

    // Two old team-ups turn out to be on one repository.
    const claimed = account();
    for (const [id, project] of [[A, 'p1'], [B, 'p2']] as const) claimed.putLink(link(id, { repo: undefined, was: { machine: '', project } }));
    claimed.claim(new Map([['p1', { key: API, label: 'acme/api' }], ['p2', { key: API, label: 'acme/api' }]]), () => true);
    expect(ids(claimed)).toEqual([A]);

    // Left: gone under both ids, on every computer of yours, and a late copy brings neither back.
    taken.dropLink(A);
    taken.take([{ k: 'l', l: link(B, { rev: 99 }) }]);
    expect(taken.byId(B)).toBeUndefined();
    expect(ids(taken)).toEqual(['tl_web333333']);
  });

  it('two computers of yours merge to the same, also when one only has the id that went', () => {
    const x = account();
    x.take([{ k: 'l', l: link(A, { since: 2, rev: 10 }) }, { k: 'l', l: link(B, { since: 9, rev: 20 }) }]);
    const y = account();
    y.take([{ k: 'l', l: link(B, { since: 9, rev: 20 }) }]);
    // An older Beluga passes a merge on without where it went: that's no leave.
    y.take([{ k: 'x', id: B, gone: 0 }, { k: 'x', id: A, gone: 0 }]);
    expect(ids(y)).toEqual([B]);
    const all = (a: TeamAccount): unknown[] => a.store().items([...a.store().versions().keys()]);
    // The merge arrives before the link it went into: never without a team-up in between.
    y.take(all(x).filter((i) => (i as { k: string }).k === 'x'));
    expect(ids(y)).toEqual([A]);
    y.take(all(x));
    x.take(all(y));
    expect([...x.store().versions()].sort()).toEqual([...y.store().versions()].sort());
    expect(y.byId(B)).toMatchObject({ id: A, since: 2 });
    expect(x.byId(A)?.since).toBe(2);
  });

  it('doubles saved by an older version merge at start; a friend who knows only the other id stays in step, and hears you leave', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'team-one-'));
    writeFileSync(path.join(dir, 'teams.json'), teamsFile([link(A), link(B, { since: 9 })]));
    // Not Now to a key of theirs, kept under the id that goes.
    writeFileSync(path.join(dir, 'team-env.json'), JSON.stringify({ passed: { [B]: ['.env\u0000NOPE'] } }));
    writeFileSync(path.join(dir, 'team-board.json'), JSON.stringify({ seq: 0, clocks: {}, tasks: { p1: [] } }));
    const you = new Computer('a'.repeat(64), new Home());
    const store = storeWith([{ id: 'p1', name: 'api' }]);
    const board = new Board({ store, dir: null, projectName: () => 'api' });
    const team = new TeamBoards({ store, mesh: you, dir, repoOf: repoOf(store) });
    team.use(new TeamBoardSync(team, { board, live: () => false, dir }));
    const env = new TeamEnv(team, { root: () => '/tmp/api', projectName: () => 'api', kept: { vars: () => ({}), add: () => 0 }, dir, read: async () => new Map([['.env', new Map([['KEY', 'v1']])]]) });
    team.use(env);
    await team.start();
    expect(team.linksOf('p1')).toHaveLength(1);
    expect(store.getState().team.teams['p1']?.mates.map((m) => m.peerId)).toEqual([FRIEND]);
    expect(JSON.parse(readFileSync(path.join(dir, 'teams.json'), 'utf8')).links).toHaveLength(1);
    expect(Object.values(JSON.parse(readFileSync(path.join(dir, 'team-env.json'), 'utf8')).passed)).toEqual([['.env\u0000NOPE']]);

    // An older Beluga with only B: it looks a link up by its exact id, and drops the rest unread.
    const mac = new FriendMac();
    mac.lands = you;
    you.friend = mac;
    const theirs = new Map<string, TeamMsg[]>([[B, []]]);
    let n = 0;
    const say = (m: TeamMsg): boolean => mac.sendTeam('', { f: `frame${String(n++).padStart(6, '0')}`, m });
    mac.on('team', (_from: string, p: { f?: string; m?: TeamMsg }) => {
      if (!p.m) return;
      mac.sendTeam('', { ack: p.f });
      if ('link' in p.m) theirs.get(p.m.link)?.push(p.m);
    });
    const heard = <K extends TeamMsg['k']>(k: K): Array<Extract<TeamMsg, { k: K }>> => theirs.get(B)!.filter((m): m is Extract<TeamMsg, { k: K }> => m.k === k);

    // Before they said a word, a task made here reaches them.
    const early = board.create({ projectId: 'p1', title: 'Early' }, me);
    await waitFor(() => heard('ops').some((m) => m.tasks.some((t) => t.id === early.id)));
    // Their word on their id is taken, and values are compared by that id's fingerprint.
    say({ k: 'env_state', link: B, files: [{ path: '.env', keys: [{ k: 'KEY', h: linkHash(B, 'v1'), l: 0, a: '', at: 0 }] }] });
    await waitFor(() => store.getState().team.envSync?.['p1']?.[0]?.state === 'same');
    // From then on only that id is used, with its own fingerprints.
    expect(team.linksOf('p1')[0]!.id).toBe(B);
    await waitFor(() => heard('env_state').at(-1)?.files[0]?.keys[0]?.h === linkHash(B, 'v1'));

    team.leave('p1');
    await waitFor(() => heard('leave').length);
    expect(store.getState().team.teams['p1']).toBeUndefined();
    env.stop();
    team.stop();
  });
});
