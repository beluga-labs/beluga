import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FriendBook } from '../../src/net/mesh/friends.js';
import { type Crowd, befriend, crowd, settle } from './helpers.js';

/**
 * BLG-1475: Kayra removed Bran's old id, then added his new one. The old key's beacon can't get in
 * (only friends may link), so the new identity says the move over its own link, and Kayra's Mac
 * folds the old chat into the new friend without adding anyone.
 */
describe('a move heard from the new identity', () => {
  let net: Crowd;
  beforeAll(async () => {
    net = await crowd();
  }, 60_000);
  afterAll(async () => {
    await net.close();
  });

  it('folds the chat of an old id you removed into the friend it moved to', async () => {
    const kayra = await net.add('kayra');
    const oldBran = await net.add('bran-old');
    await befriend(oldBran, kayra);
    oldBran.mesh.sendDm(kayra.identity.peerId, 'from november');
    await settle(() => kayra.mesh.dmHistory(oldBran.identity.peerId).some((m) => m.text === 'from november'));

    const oldFriends = new FriendBook(path.join(oldBran.dir, 'friends.json')).all();
    kayra.mesh.removeFriend(oldBran.identity.peerId);
    await oldBran.stop();

    const newBran = await net.add('bran');
    await befriend(newBran, kayra);
    await newBran.mesh.announceMove(oldBran.identity, oldFriends, () => undefined);

    await settle(() => kayra.mesh.dmHistory(newBran.identity.peerId).some((m) => m.text === 'from november'));
    const people = kayra.mesh.summary().friends.map((f) => f.peerId);
    expect(people).toContain(newBran.identity.peerId);
    expect(people).not.toContain(oldBran.identity.peerId);
    expect(kayra.mesh.dmHistory(oldBran.identity.peerId)).toHaveLength(0);
  }, 60_000);
});
