import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from '../../src/core/board/board.js';
import { prepareMoved } from '../../src/core/board/moved.js';
import { ownPlaceWords } from '../../src/core/team/model.js';
import { TeamBoardSync } from '../../src/core/team/board-sync.js';
import { TeamBoards } from '../../src/core/team/service.js';
import { waitFor } from '../helpers.js';
import { API, Computer, FRIEND, FriendMac, Home, me, repoOf, storeWith } from './own-computers.js';

/**
 * One repository on two of your computers is one board, with a team-up or without (BLG-1901): each
 * computer runs its own team service and board, linked only as the test says.
 */

const undo: Array<() => void> = [];
afterEach(() => {
  for (const fn of undo.splice(0).reverse()) fn();
});

interface Options {
  /** An older Beluga: only the store of teamed projects. */
  readonly older?: boolean;
  readonly dir?: string;
  readonly origin?: string;
  /** Its clock is this much ahead. */
  readonly ahead?: number;
}

function computer(home: Home, letter: string, opts: Options = {}) {
  const mesh = new Computer(letter.repeat(64), home);
  const projectId = `p${letter}`;
  const store = storeWith([{ id: projectId, name: 'api' }]);
  if ('origin' in opts) store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => ({ ...p, ...(opts.origin ? { origin: opts.origin } : {}) })) });
  const board = new Board({ store, dir: opts.dir ?? null, projectName: () => 'api' });
  const live = new Set<string>();
  const boot = async () => {
    const team = new TeamBoards({ store, mesh, dir: opts.dir ?? null, repoOf: 'origin' in opts ? async () => undefined : repoOf(store), now: () => Date.now() + (opts.ahead ?? 0), hereName: () => (letter === 'a' ? 'Mac mini' : 'MacBook') });
    const sync = new TeamBoardSync(team, { board, live: (id) => live.has(id), dir: opts.dir ?? null });
    if (opts.older) Object.assign(sync, { ownBoards: undefined });
    team.use(sync);
    await team.start();
    undo.push(() => team.stop());
    return { team, sync };
  };
  const m = { mesh, projectId, store, board, live, team: undefined as unknown as TeamBoards, sync: undefined as unknown as TeamBoardSync, start: async () => void Object.assign(m, await boot()), add: (title: string, more: { private?: boolean; status?: 'done' } = {}) => board.create({ projectId, title, ...more }, me) };
  return m;
}
type Mac = ReturnType<typeof computer>;

async function pair(a: Options = {}, b: Options = {}) {
  const home = new Home();
  const mini = computer(home, 'a', a);
  const book = computer(home, 'b', b);
  return { home, mini, book };
}

async function linked(a: Options = {}, b: Options = {}) {
  const p = await pair(a, b);
  await p.mini.start();
  await p.book.start();
  p.home.link(p.mini.mesh, p.book.mesh);
  return p;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A board as the person sees it. */
const shown = (m: Mac) => m.board.list().map((i) => [i.id, i.number, i.title, i.status, Boolean(i.private), i.archivedAt ?? 0].join('|')).sort();
const agree = (x: Mac, y: Mac) => waitFor(() => shown(x).join('\n') === shown(y).join('\n') && x.board.list().length);
/** You and a friend are a team on the repository, as made on `m` at `since`. */
const teamUp = (m: Mac, since = Date.now()) => m.team.account.take([{ k: 'l', l: { id: 'tl_api111111', peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since, rev: 1 } }]);

/** A friend linked to these computers: everything they're ever sent, as text. */
function friendOf(...macs: Mac[]) {
  const mac = new FriendMac();
  mac.lands = macs[0]!.mesh;
  const got: string[] = [];
  mac.on('team', (_from: string, payload: unknown) => got.push(JSON.stringify(payload)));
  for (const m of macs) m.mesh.friend = mac;
  return { got: () => got.join('\n'), up: () => macs.forEach((m) => m.mesh.emit('link', FRIEND)) };
}

describe('one board on your own computers, with no team-up (BLG-1901)', () => {
  it('the report: a project opened on the Mac mini, then worked on on the MacBook, shows both computers’ tasks on both', async () => {
    const { home, mini, book } = await pair();
    const first = mini.add('Made on the mini');
    await mini.start();
    await book.start();
    home.link(mini.mesh, book.mesh);
    const second = book.add('Made on the MacBook');
    await waitFor(() => book.board.get(first.id) && mini.board.get(second.id));
    await agree(mini, book);
  });

  it('a task changed, archived, brought back, made private or deleted on either shows the same on the other', async () => {
    const { mini, book } = await linked();
    const t = mini.add('Rate limits');
    await waitFor(() => book.board.get(t.id));
    book.board.update(t.id, { title: 'Rate limits per key', status: 'done' }, me);
    book.board.editBrief(t.id, 'goal', 'Stop abuse', me);
    await waitFor(() => mini.board.get(t.id)?.brief.goal === 'Stop abuse' && mini.board.get(t.id)?.status === 'done');
    mini.board.archive(t.id, me);
    await waitFor(() => book.board.get(t.id)?.archivedAt);
    expect(book.board.get(t.id)!.archivedAt).toBe(mini.board.get(t.id)!.archivedAt);
    book.board.unarchive(t.id, me);
    await waitFor(() => !mini.board.get(t.id)!.archivedAt);

    book.board.setPrivate(t.id, true, me);
    await waitFor(() => mini.board.get(t.id)?.private);
    mini.board.update(t.id, { title: 'Only mine' }, me);
    await waitFor(() => book.board.get(t.id)?.title === 'Only mine');
    mini.board.setPrivate(t.id, false, me);
    await waitFor(() => book.board.get(t.id) && !book.board.get(t.id)!.private);
    await agree(mini, book);
    expect(book.board.get(t.id)!.title).toBe('Only mine');

    const secret = book.add('A private one', { private: true });
    await waitFor(() => mini.board.get(secret.id)?.private);
    mini.board.remove(secret.id);
    book.board.remove(t.id);
    await waitFor(() => !book.board.get(secret.id) && !mini.board.get(t.id));
    await pause(50);
    expect([shown(mini), shown(book)]).toEqual([[], []]);
  });

  it('tasks both had before are all kept, archived and private ones too, each with one number: the older keeps it', async () => {
    const { home, mini, book } = await pair();
    const mine = ['One', 'Two', 'Three'].map((x) => mini.add(x));
    const done = mini.add('Old', { status: 'done' });
    mini.board.archive(done.id, me);
    await pause(5);
    const theirs = ['Uno', 'Dos'].map((x) => book.add(x));
    const secret = book.add('Private', { private: true });
    await mini.start();
    await book.start();
    home.link(mini.mesh, book.mesh);
    const unique = (m: Mac) => m.board.list().length === 7 && new Set(m.board.list().map((i) => i.key)).size === 7;
    await waitFor(() => unique(mini) && unique(book));
    await agree(mini, book);
    expect(mine.map((t) => book.board.get(t.id)!.number)).toEqual([1, 2, 3]);
    expect(book.board.get(done.id)!.archivedAt).toBeTruthy();
    expect(mini.board.get(secret.id)!.private).toBe(true);
    // An old key still opens its task where it was said, unless another has it now.
    expect(theirs.map((t) => book.board.get(t.id)!.aliases)).toEqual([['AP-1'], ['AP-2']]);
  });

  it('one that was offline catches up, with changes on both sides and a delete made while its network was off', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'own-board-'));
    undo.push(() => rmSync(dir, { recursive: true, force: true }));
    const { home, mini, book } = await linked({}, { dir });
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => mini.add(x)) as [ReturnType<Mac['add']>, ReturnType<Mac['add']>, ReturnType<Mac['add']>, ReturnType<Mac['add']>];
    await waitFor(() => book.board.list().length === 4);
    home.unlink(mini.mesh, book.mesh);
    book.team.stop();
    // Off: a delete here, changes there, a number and a title of one task at once.
    book.board.remove(a.id);
    book.board.update(b.id, { priority: 'high' }, me);
    const late = book.add('Made while off');
    mini.board.update(c.id, { title: 'c2' }, me);
    mini.board.renumber(c.id, 40);
    mini.board.update(c.id, { title: 'c3', status: 'in_progress' }, me);
    mini.board.remove(d.id);
    await book.start();
    home.link(mini.mesh, book.mesh);
    await waitFor(() => mini.board.get(late.id) && !mini.board.get(a.id) && !book.board.get(d.id) && book.board.get(c.id)?.title === 'c3');
    await agree(mini, book);
    expect(mini.board.get(b.id)!.priority).toBe('high');
    expect(mini.board.get(c.id)).toMatchObject({ number: 40, title: 'c3', status: 'in_progress' });
  });

  it('parents and blockers made after a task stay on both, and an epic keeps the status it was given', async () => {
    const { home, mini, book } = await pair();
    const child = mini.add('Child');
    const epic = mini.add('Epic');
    const blocker = mini.add('Blocker');
    mini.board.update(child.id, { parent: epic.id, status: 'in_progress' }, me);
    mini.board.relate(child.id, 'blocked_by', blocker.id, true, me);
    mini.board.update(epic.id, { status: 'todo' }, me);
    book.add('Clashes with the child');
    await mini.start();
    await book.start();
    home.link(mini.mesh, book.mesh);
    await waitFor(() => book.board.list().length === 4 && mini.board.list().length === 4);
    book.board.update(child.id, { priority: 'high' }, me);
    await waitFor(() => mini.board.get(child.id)?.priority === 'high');
    await agree(mini, book);
    for (const m of [mini, book]) expect(m.board.get(child.id)).toMatchObject({ parent: epic.id, blockedBy: [blocker.id] });
    expect(book.board.get(epic.id)!.status).toBe('todo');
  });

  it('says where a task runs: on the other computer, or the place that one started it on, and not once it’s over', async () => {
    const { home, mini, book } = await linked();
    const t = mini.add('Here');
    const f = mini.add('On the factory');
    mini.live.add('ws1');
    mini.board.linkWorktree(t.id, 'ws1', { name: 'x' }, me);
    mini.board.setRunsOn(f.id, { place: 'l', name: 'lucebox', kind: 'factory', worktree: 'w', state: 'working', at: 1 }, me);
    const words = (id: string) => ownPlaceWords(book.store.getState().team, id);
    await waitFor(() => words(t.id) === 'On Mac mini' && words(f.id) === 'On lucebox');
    expect(ownPlaceWords(mini.store.getState().team, t.id)).toBeUndefined();
    // Its worktree went while it was off: it says so when it starts again.
    home.unlink(mini.mesh, book.mesh);
    mini.team.stop();
    mini.live.clear();
    await mini.start();
    home.link(mini.mesh, book.mesh);
    await waitFor(() => words(t.id) === undefined && words(f.id) === 'On lucebox');
  });

  it('any git host counts; a project with no origin is never matched by its name', async () => {
    const lab = await linked({ origin: 'git@gitlab.com:acme/api.git' }, { origin: 'https://gitlab.com/acme/api' });
    const t = lab.mini.add('On GitLab');
    await waitFor(() => lab.book.board.get(t.id));
    const bare = await linked({ origin: '' }, { origin: '' });
    bare.mini.add('Only a folder');
    await pause(100);
    expect(bare.book.board.list()).toEqual([]);
  });

  it('a plan’s task that moves to a computer that has it stays one task, and a move that fails deletes nothing', async () => {
    const { mini, book } = await linked();
    const t = mini.add('Planned');
    await waitFor(() => book.board.get(t.id));
    book.board.linkWorktree(t.id, 'ws-book', { name: 'y' }, me);
    book.board.update(t.id, { status: 'in_progress' }, me);
    mini.live.add('ws-mini');
    mini.board.linkWorktree(t.id, 'ws-mini', { name: 'x' }, me);
    const place = () => ownPlaceWords(book.store.getState().team, t.id);
    await waitFor(() => mini.board.get(t.id)?.status === 'in_progress' && place() === 'On Mac mini');
    const put = () => {
      const moved = prepareMoved(book.board.state(), [mini.board.get(t.id)!], { projectOf: () => book.projectId, board: book.projectId, ...book.board.keysFor(book.projectId), from: 'Mac mini', by: me, at: Date.now() });
      book.board.putMoved(moved.issues, {});
      return moved.issues.map((i) => i.id);
    };
    expect(put()).toEqual([t.id]);
    book.board.dropMoved([t.id]);
    await waitFor(() => book.board.get(t.id)?.status === 'in_progress' && mini.board.get(t.id)?.status === 'in_progress');
    expect(book.board.get(t.id)!.worktrees).toEqual(['ws-book']);
    await waitFor(() => book.board.get(t.id));
    await pause(50);
    expect(mini.board.get(t.id)).toBeTruthy();
    // It goes through: the record left behind never archives the task where it runs now.
    put();
    mini.board.movedAway([t.id], 'MacBook', me);
    await waitFor(() => !place());
    book.board.update(t.id, { status: 'in_progress' }, me);
    await pause(50);
    expect(book.board.get(t.id)).toMatchObject({ status: 'in_progress', key: 'AP-1' });
    expect(book.board.get(t.id)!.archivedAt).toBeUndefined();
  });
});

describe('your computers’ board and a team (BLG-1901)', () => {
  it('a teammate never gets a private task, nor one archived or deleted before the team-up; leaving loses nothing', async () => {
    const { mini, book } = await linked();
    const open = mini.add('Open task');
    mini.add('SECRET mini', { private: true });
    const hidden = book.add('SECRET later');
    const old = book.add('ARCHIVED before', { status: 'done' });
    const gone = book.add('DELETED before');
    await waitFor(() => mini.board.list().length === 5);
    book.board.setPrivate(hidden.id, true, me);
    book.board.archive(old.id, me);
    book.board.remove(gone.id);
    await waitFor(() => mini.board.get(hidden.id)?.private && mini.board.get(old.id)?.archivedAt && !mini.board.get(gone.id));
    await pause(5);

    const ata = friendOf(mini, book);
    teamUp(mini);
    await waitFor(() => mini.team.teamed(mini.projectId) && book.team.teamed(book.projectId) && ata.got().includes('Open task'));
    const during = book.add('SECRET during', { private: true });
    mini.board.update(hidden.id, { title: 'SECRET edited' }, me);
    await waitFor(() => mini.board.get(during.id) && book.board.get(hidden.id)?.title === 'SECRET edited');
    ata.up();
    await pause(150);
    expect(ata.got()).not.toMatch(/SECRET|ARCHIVED|DELETED/);
    // Out of the Archive, it's the team's too, whole.
    mini.board.unarchive(old.id, me);
    await waitFor(() => ata.got().includes('ARCHIVED before'));

    const before = shown(mini).length;
    mini.team.leave(mini.projectId);
    await waitFor(() => !book.team.teamed(book.projectId));
    const after = book.add('After the team');
    await waitFor(() => mini.board.get(after.id));
    await agree(mini, book);
    expect(shown(mini)).toHaveLength(before + 1);
    expect(mini.board.get(open.id)).toBeTruthy();
    await pause(50);
    expect(ata.got()).not.toMatch(/SECRET|After the team/);
  });

  it('a task a teammate deleted never goes to a later team-up, and a copy from before a computer was forgotten is never sent', async () => {
    const { home, mini, book } = await linked();
    const t = mini.add('DELETED by Ata');
    const old = mini.add('SECRET since');
    teamUp(mini);
    await waitFor(() => mini.team.teamed(mini.projectId) && book.team.teamed(book.projectId));
    mini.sync.receive(FRIEND, { k: 'ops', link: 'tl_api111111', tasks: [{ id: t.id, fields: { deleted: { v: true, l: Number.MAX_SAFE_INTEGER - 9, a: FRIEND } }, acts: [] }] });
    await waitFor(() => !mini.board.get(t.id) && !book.board.get(t.id));
    mini.team.leave(mini.projectId);
    await waitFor(() => !book.team.teamed(book.projectId));
    await pause(5);
    const ata = friendOf(mini);
    const again = (id: string) => mini.team.account.take([{ k: 'l', l: { id, peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since: Date.now(), rev: 1 } }]);
    again('tl_api222222');
    await waitFor(() => ata.got().includes('SECRET since'));
    expect(ata.got()).not.toContain('DELETED');
    mini.team.leave(mini.projectId);

    // The MacBook is forgotten: the board is this computer's alone, until the next team-up.
    home.unlink(mini.mesh, book.mesh);
    home.computers.delete(book.mesh.deviceAddress);
    mini.store.dispatch({ type: 'net_summary', summary: mini.store.getState().network });
    mini.board.setPrivate(old.id, true, me);
    mini.add('Made alone');
    const mia = friendOf(mini);
    again('tl_api333333');
    await waitFor(() => mia.got().includes('Made alone'));
    expect(mia.got()).not.toMatch(/SECRET|DELETED/);
  });

  it('a computer that was away while a task was made private and you teamed up doesn’t send its old copy of it', async () => {
    // The MacBook hears of the team-up a minute after it was made.
    const { home, mini, book } = await linked({}, { ahead: 60_000 });
    const t = mini.add('SECRET soon');
    const open = mini.add('Open task');
    await waitFor(() => book.board.list().length === 2);
    home.unlink(mini.mesh, book.mesh);
    mini.board.setPrivate(t.id, true, me);
    await pause(5);
    teamUp(mini);
    const ata = friendOf(book);
    home.link(mini.mesh, book.mesh);
    ata.up();
    await waitFor(() => book.team.teamed(book.projectId));
    ata.up();
    await waitFor(() => ata.got().includes('Open task'), 6_000);
    expect(book.board.get(t.id)!.private).toBe(true);
    expect(book.board.get(open.id)).toBeTruthy();
    ata.up();
    await pause(100);
    expect(ata.got()).not.toContain('SECRET');
  }, 15_000);

  it('a computer of yours on an older Beluga still shares a team’s board, and never hears of a private task', async () => {
    const { home, mini, book } = await linked({}, { older: true });
    const frames: string[] = [];
    const handle = book.mesh.account.handle.bind(book.mesh.account);
    Object.assign(book.mesh.account, { handle: (peer: string, raw: unknown) => ((raw as { s?: string }).s?.startsWith('team-board') && frames.push(JSON.stringify(raw)), handle(peer, raw)) });
    const alone = mini.add('Before the team');
    await pause(50);
    expect(book.board.get(alone.id)).toBeUndefined();
    teamUp(mini);
    await waitFor(() => book.board.get(alone.id));
    mini.add('SECRET', { private: true });
    const back = book.add('From the older one');
    await waitFor(() => mini.board.get(back.id));
    book.board.update(alone.id, { status: 'done' }, me);
    await waitFor(() => mini.board.get(alone.id)?.status === 'done');
    home.unlink(mini.mesh, book.mesh);
    home.link(mini.mesh, book.mesh);
    await pause(100);
    expect(frames.join()).not.toContain('SECRET');
    expect(book.board.list().map((i) => i.title)).not.toContain('SECRET');
  });

  it('only the computer that claimed a new task for the tracker sends it, though both claim as you', async () => {
    const { mini, book } = await linked();
    const t = mini.add('To Linear');
    await waitFor(() => book.board.get(t.id));
    mini.sync.claimTracker(t.id, { provider: 'linear', claim: mini.team.self, at: 1234 });
    await waitFor(() => book.sync.trackerOf(t.id));
    expect([mini.sync.claimedHere(t.id, 1234), book.sync.claimedHere(t.id, 1234)]).toEqual([true, false]);
  });
});
