import { describe, expect, it } from 'vitest';
import { type DesktopNote, Notifier } from '../src/core/notify.js';
import { Store, initialState } from '../src/core/store.js';
import type { AskedBy } from '../src/shared/asked-by.js';
import type { FactoryView } from '../src/shared/factory.js';
import { useFactoryNet } from './factory-net.js';

/**
 * The people side of a factory (BLG-1569): knocks and join requests reach the owner or the admins as
 * NeedsYou items whose Allow lets the person in; a question in a member's item rings only that
 * member's devices, and admins see what waits once that member is away; claiming a board task
 * assigns it, and its work starts Claimed.
 */

const WA = 'wt-aaaaaaaa-aaa';
const WT = 'wt-tttttttt-ttt';

const workspace = (id: string, by: AskedBy | undefined, name: string, kind = 'chat') => ({ id, name, kind, path: '/tmp/x', projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false, ...(by ? { askedBy: by } : {}) });
const project = (...workspaces: ReturnType<typeof workspace>[]) => ({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces }] }) as never;

const net = useFactoryNet();

describe('questions go to the owner’s devices', () => {
  const ALICE: AskedBy = { kind: 'member', id: 'aliceAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'Alice' };

  function factoryNotifier(askers: Record<string, boolean>) {
    const store = new Store(initialState('room'));
    store.dispatch(project(workspace(WA, ALICE, 'Fix the login')));
    store.dispatch({ type: 'askers', askers });
    const desktop: DesktopNote[] = [];
    const devices: string[] = [];
    const admins: string[] = [];
    const notifier = new Notifier({ store, burstMs: 0, desktop: (n) => void desktop.push(n), toDevice: (device) => (devices.push(device), true), toAdmins: (_by, n) => (admins.push(n.title), true) });
    notifier.notify({ kind: 'needsYou', tag: 'approval', ref: 'a1', title: 'Allow a command?', body: 'npm test', channel: `ws:${WA}` });
    return { desktop, devices, admins };
  }

  it('rings only the member who owns it while they’re around, and tells the admins once they’re away', async () => {
    const around = factoryNotifier({ [ALICE.id]: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(around).toEqual({ desktop: [], devices: [ALICE.id], admins: [] });
    const away = factoryNotifier({});
    await new Promise((r) => setTimeout(r, 20));
    expect(away).toEqual({ desktop: [], devices: [], admins: ['Waits for Alice: Allow a command?'] });
  });
});

describe('claiming a board task', () => {
  it('assigns it to the caller, and the worktree doing it starts Claimed', async () => {
    const assigned: Array<{ issue: string; to: string | undefined }> = [];
    const board = { assign: (issue: string, to: { id: string; name: string } | null) => void assigned.push({ issue, to: to?.name }) };
    const { box, bob, screenA, screenB, fid } = await net.factoryWithTwo({ board });
    box.store.dispatch(project(workspace(WT, undefined, 'BLG-1 work', 'worktree')));
    box.store.dispatch({ type: 'board_issue', issue: { id: 'i1', key: 'BLG-1', title: 'Make login fast', worktrees: [WT] } } as never);

    await screenB.call('factory.claim', fid, { kind: 'task', id: 'BLG-1' });
    expect(assigned).toEqual([{ issue: 'i1', to: 'Bob' }]);
    const seen = ((await screenA.call('factory.list')) as FactoryView[])[0]!.items.find((i) => i.item.id === WT);
    expect(seen?.owned).toEqual({ owner: bob.identity.peerId, access: 'claimed', letIn: [] });
    // Its work is Bob's now: he may stop its run; a task not on the board can't be released.
    expect(box.factory!.policy.refuses(bob.identity.peerId, 'host.stopRun', [`ws:${WT}`])).toBeUndefined();
    await expect(screenB.call('factory.release', fid, { kind: 'task', id: 'BLG-2' })).rejects.toThrow(/isn’t on this factory’s board/);
  }, 120_000);
});
