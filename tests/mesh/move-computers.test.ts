import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ShareLedger } from '../../src/core/sync/ledger.js';
import { generateIdentity } from '../../src/net/crypto.js';
import { FriendBook } from '../../src/net/mesh/friends.js';
import { meshKeys } from '../../src/net/mesh/keys.js';
import { planSynced } from '../../src/net/mesh/move-log.js';
import { signMove } from '../../src/net/mesh/moves.js';
import { mac } from '../friend-share/helpers.js';
import { type Crowd, SLOW, befriend, crowd, settle } from './helpers.js';

let net: Crowd | undefined;
afterEach(async () => {
  await net?.close();
  net = undefined;
});

describe('a friend’s identity moves (BLG-1911)', () => {
  it('reaches your other computer too: one friend there, with what waited for the old id', async () => {
    net = await crowd();
    const kay = await net.add('kay');
    const theo = await net.add('theo');
    await befriend(kay, theo);
    const mini = await net.addDevice(kay, 'kay-mini');
    const old = theo.identity.peerId;
    await settle(() => mini.friend(old));
    const friends = new FriendBook(path.join(theo.dir, 'friends.json')).all();
    await theo.stop();
    mini.mesh.sendDm(old, 'are you there?');
    const heard: string[] = [];
    mini.mesh.on('moved', (m) => heard.push(`${m.from}>${m.to}`));

    const account = await net.add('theo-account');
    const next = account.identity.peerId;
    await account.mesh.announceMove(theo.identity, friends, () => undefined);
    await settle(() => kay.friend(next) && mini.friend(next) && heard.length);
    expect(heard).toEqual([`${old}>${next}`]);
    for (const c of [kay, mini]) {
      expect(c.mesh.summary().friends.map((f) => f.peerId)).toEqual([next]);
      expect(c.mesh.movedFriends()).toEqual([{ from: old, to: next }]);
    }
    expect(mini.mesh.dmHistory(next).map((m) => m.text)).toEqual(['are you there?']);
  }, 60_000 * SLOW);

  it('one passed on by another computer of yours still needs the friend’s own keys', async () => {
    const [me, old, next, other] = await Promise.all([1, 2, 3, 4].map(() => meshKeys(generateIdentity())));
    const n = signMove(old!, next!, 'Theo', 1);
    const self = me!.card.peerId;
    const book = (...known: Array<readonly [string, string]>) => (id: string) => new Map(known).get(id);
    expect(planSynced(n, self, book([old!.card.peerId, old!.card.publicKey]))).toBe('full');
    expect(planSynced(n, self, book([next!.card.peerId, next!.card.publicKey]))).toBe('fold');
    expect(planSynced(n, self, book())).toBe('wait');
    expect(planSynced(n, self, book([old!.card.peerId, other!.card.publicKey]))).toBeUndefined();
    expect(planSynced(n, old!.card.peerId, book())).toBeUndefined();
  });

  it('a computer that was off and hears of it late doesn’t bring back a friend you removed since, or a folder you took back', async () => {
    const [old, next] = await Promise.all([meshKeys(generateIdentity()), meshKeys(generateIdentity())]);
    const [mac1, mini] = [1, 2].map(() => new FriendBook(path.join(mkdtempSync(path.join(tmpdir(), 'late-')), 'friends.json')));
    mac1!.add(old!.card, 'Theo');
    mini!.take(mac1!.items([old!.card.peerId]));
    mac1!.move(old!.card.peerId, next!.card);
    mac1!.remove(next!.card.peerId);
    mini!.move(old!.card.peerId, next!.card, true);
    const all = (b: FriendBook) => b.items([...b.versions().keys()]);
    mac1!.take(all(mini!));
    mini!.take(all(mac1!));
    expect([mac1!.all(), mini!.all()]).toEqual([[], []]);

    const [here, away] = [new ShareLedger(), new ShareLedger()];
    here.bindSelf('mac');
    away.bindSelf('mini');
    const share = { label: 'Docs', sync: false, writable: false, private: true };
    const id = here.put({ ...share, allowed: ['old', 'lea'] }, '/tmp/docs', 'Mac');
    const pass = (a: ShareLedger, b: ShareLedger): void => b.take(a.items([...a.versions().keys()]), 'x');
    pass(here, away);
    here.movePeer('old', 'new');
    here.put({ ...share, allowed: ['lea'] }, '/tmp/docs', 'Mac', { id });
    away.movePeer('old', 'new');
    pass(away, here);
    pass(here, away);
    expect([here.get(id)?.allowed, away.get(id)?.allowed]).toEqual([['lea'], ['lea']]);
  });

  it('what you share with them, and they with you, goes on under the new id with the same rights', async () => {
    net = await crowd();
    const kay = await mac(net, 'kay');
    const [old, next] = [generateIdentity().peerId, generateIdentity().peerId];
    await kay.stop();
    writeFileSync(path.join(kay.person.dir, 'project-shares.json'), JSON.stringify({ grants: { p1: { [old]: { role: 'view', only: ['w1'] } } }, sent: { [old]: { p1: { sig: 'x', ws: ['w1'] } } }, folders: {} }));
    writeFileSync(path.join(kay.person.dir, 'shared-projects.json'), JSON.stringify({ projects: [{ owner: old, ownerName: 'Theo', id: 'p9', name: 'web', role: 'contribute', worktrees: [{ id: 'w9', name: 'login' }], members: [{ peerId: old, name: 'Theo', role: 'contribute' }], history: {} }], folders: [], folderAt: {} }));
    await kay.start();
    kay.shares.movePeer(old, next);
    expect(kay.store.getState().sharedProjects.map((p) => [p.owner, p.members.map((m) => m.peerId)])).toEqual([[next, [next]]]);
    expect(kay.store.getState().shared.filter((w) => w.id === 'w9').map((w) => w.owner)).toEqual([next]);
    const saved = JSON.parse(readFileSync(path.join(kay.person.dir, 'project-shares.json'), 'utf8')) as { grants: unknown; sent: Record<string, unknown> };
    expect(saved.grants).toEqual({ p1: { [next]: { role: 'view', only: ['w1'] } } });
    expect(saved.sent[old]).toBeUndefined();
    await kay.close();
  }, 30_000 * SLOW);
});
