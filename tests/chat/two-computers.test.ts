import { afterAll, beforeAll, expect, it } from 'vitest';
import { type Chat, startChat } from '../../src/core/chat/launch.js';
import type { Session } from '../../src/core/session.js';
import { Store, initialState } from '../../src/core/store.js';
import { OwnWork, attachOwnWork } from '../../src/machines/own-work.js';
import { type Crowd, type Person, befriend, crowd, settle } from '../mesh/helpers.js';

/** One ask of someone's agent, over a real network, when they have two computers. */

let net: Crowd;
const chats: Chat[] = [];
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  chats.forEach((c) => c.stop());
  await net?.close();
});

/** That computer's chats, its agent, and what it tells their other computers. */
function computer(p: Person, used: number, answered: string[]): OwnWork {
  const store = new Store(initialState('room'));
  const session = {
    store,
    answersChats: true,
    answerChat: async () => (answered.push(p.name), `from ${p.name}`),
    agentRef: { runtime: 'claude' },
    notifier: { notify: () => undefined },
  } as unknown as Session;
  const own = new OwnWork({
    port: { self: p.mesh.deviceAddress, duties: p.mesh.duties, send: (channel, payload, to) => p.mesh.sendOwn(channel, payload, to) },
    here: () => ({ projects: [], sentinels: [], linked: [], used, chats: true }),
    runOn: () => undefined,
  });
  p.mesh.on('own', (e) => void own.heard(e.from, e.channel, e.payload));
  p.mesh.on('sibling', (e) => own.sibling(e.address, e.up));
  own.announce();
  attachOwnWork(session, own);
  chats.push(startChat({ mesh: p.mesh, store, session, dir: p.dir }));
  return own;
}

it('the one they used last answers a friend, and the one they wrote on answers themselves', async () => {
  const [ann, bob] = await Promise.all([net.add('ann'), net.add('bob')]);
  await befriend(ann, bob);
  const laptop = await net.addDevice(bob, 'laptop');
  const [me, friend] = [bob.identity.peerId, ann.identity.peerId];
  await settle(() => ann.mesh.linkedDevices(me).length === 2 && bob.mesh.siblingLinks().length && laptop.mesh.siblingLinks().length);
  const answered: string[] = [];
  const owns = [computer(bob, 1_000, answered), computer(laptop, 2_000, answered)];
  await settle(() => owns.every((o) => o.siblings().length === 1));

  const ask = ann.mesh.sendDm(me, 'what are you working on?', { ask: { to: [me] } });
  await settle(() => ann.mesh.conversation(`dm:${me}`).some((m) => m.claude?.for === ask.id));
  const own = bob.mesh.sendDm(friend, 'my agent, look', { ask: { to: [me] } });
  await settle(() => [bob, laptop].every((p) => p.mesh.conversation(`dm:${friend}`).some((m) => m.claude?.for === own.id)));
  expect(answered).toEqual(['laptop', 'bob']);
}, 60_000);
