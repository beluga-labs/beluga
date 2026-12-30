import { describe, expect, it, vi } from 'vitest';
import { TRUST_INFO, defaultTrust, reachOf, requesterTrust, theirTrustIn, trustOf } from '../src/core/trust.js';
import { People, type PeopleDeps } from '../src/core/people.js';
import { TrustSync } from '../src/core/trust-sync.js';
import { Store, initialState, reduce, type DomainState, type Policy } from '../src/core/store.js';
import type { Settings } from '../src/core/settings.js';
import type { PeerInfo } from '../src/protocol.js';

const peer = (peerId: string, name = peerId): PeerInfo => ({ peerId, name, agent: true, shares: [] });
const SELF = 'self-peer-id';
const BOB = 'bob-peer-id';
const ANN = 'ann-peer-id';

const withSelf = (policy: Policy = 'ask'): DomainState => reduce(initialState('r', policy), { type: 'welcome', self: peer(SELF, 'kay') });

describe('trust', () => {
  it('theirTrustIn reads their card first, then their room grant, else unknown', () => {
    const card = { trust: 'full' as const };
    const grant = { level: 'ask' as const };
    expect(theirTrustIn({ gateway: { cards: { [BOB]: card } }, granted: { [BOB]: grant } }, BOB)).toBe('full');
    expect(theirTrustIn({ gateway: { cards: {} }, granted: { [BOB]: grant } }, BOB)).toBe('ask');
    expect(theirTrustIn({ gateway: { cards: {} }, granted: {} }, BOB)).toBeUndefined();
  });

  it('defaultTrust maps policy to a level', () => {
    expect(defaultTrust({ policy: 'deny' })).toBe('blocked');
    expect(defaultTrust({ policy: 'auto' })).toBe('trusted');
    expect(defaultTrust({ policy: 'ask' })).toBe('ask');
  });

  it('you always fully trust yourself, whatever the policy or levels', () => {
    const s = reduce(withSelf('deny'), { type: 'trust_level', peerId: SELF, level: 'blocked' });
    expect(trustOf(s, SELF)).toBe('full');
  });

  it('requesterTrust gives the same answers as trustOf and reachOf', () => {
    const s = reduce(reduce(withSelf('auto'), { type: 'trust_level', peerId: BOB, level: 'blocked' }), { type: 'trust_level', peerId: ANN, level: 'full' });
    for (const id of [SELF, BOB, ANN, 'someone-else']) expect(requesterTrust(s, id)).toEqual({ level: trustOf(s, id), reach: reachOf(s, id) });
  });

  it('an explicit level beats the policy default', () => {
    const s = reduce(withSelf('auto'), { type: 'trust_level', peerId: BOB, level: 'blocked' });
    expect(trustOf(s, BOB)).toBe('blocked');
    expect(trustOf(s, ANN)).toBe('trusted');
    expect(trustOf(withSelf('deny'), ANN)).toBe('blocked');
  });

  it('a friend who is not in the room keeps the trust you saved for them', () => {
    // Theo posts in a shared worktree through the friends network: never a room peer, so no live level.
    const s = reduce(withSelf('ask'), { type: 'remembered', people: { [BOB]: { name: 'Theo', trust: 'full' } } });
    expect(trustOf(s, BOB)).toBe('full');
    expect(reachOf(s, BOB)).toBe('full');
    // A level chosen in the room now still wins over the saved one.
    expect(trustOf(reduce(s, { type: 'trust_level', peerId: BOB, level: 'ask' }), BOB)).toBe('ask');
    expect(trustOf(s, ANN)).toBe('ask');
  });

  it('reachOf: full trust reaches everywhere, else your access choice, default folder', () => {
    let s = withSelf();
    expect(reachOf(s, BOB)).toBe('folder');
    expect(reachOf(s, SELF)).toBe('full');
    s = reduce(s, { type: 'access', peerId: BOB, scope: 'full' });
    expect(reachOf(s, BOB)).toBe('full');
    s = reduce(s, { type: 'access', peerId: ANN, scope: 'folder' });
    s = reduce(s, { type: 'trust_level', peerId: ANN, level: 'full' });
    expect(reachOf(s, ANN)).toBe('full');
    s = reduce(s, { type: 'trust_level', peerId: ANN, level: 'trusted' });
    expect(reachOf(s, ANN)).toBe('folder');
  });
});

const setup = (saved: Settings['people'] = {}) => {
  const store = new Store(withSelf());
  const save = vi.fn<PeopleDeps['save']>();
  const toast = vi.fn<PeopleDeps['toast']>();
  const deps: PeopleDeps = { store, selfId: () => SELF, saved, save, toast };
  const people = new People(deps);
  const join = (...ps: PeerInfo[]) => {
    const before = store.getState().peers;
    const after = [...before, ...ps];
    store.dispatch({ type: 'peers', peers: after });
    people.onPeers(before, after);
  };
  return { store, save, toast, people, join };
};

describe('People', () => {
  it('re-applies saved levels when someone joins (no prompt)', () => {
    const { store, join } = setup({ [BOB]: { name: 'bob', trust: 'full' } });
    join(peer(BOB, 'bob'));
    expect(store.getState().levels[BOB]).toBe('full');
    expect(store.getState().trustPrompts).toEqual([]);
  });

  it('asks about unknown people, once', () => {
    const { store, join, people } = setup();
    join(peer(ANN, 'ann'));
    expect(store.getState().trustPrompts).toEqual([ANN]);
    expect(store.getState().levels[ANN]).toBeUndefined();
    // Already-known peers are not prompted again.
    const spy = vi.spyOn(store, 'dispatch');
    const now = store.getState().peers;
    people.onPeers(now, now);
    expect(spy).not.toHaveBeenCalled();
  });

  it('setTrust applies, hides the prompt, saves with the name, publishes and toasts', () => {
    const { store, join, people, save, toast } = setup();
    join(peer(ANN, 'ann'));
    people.setTrust(ANN, 'trusted');
    const s = store.getState();
    expect(s.levels[ANN]).toBe('trusted');
    expect(s.trustPrompts).toEqual([]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenLastCalledWith({ [ANN]: { name: 'ann', trust: 'trusted' } });
    expect(s.remembered).toEqual({ [ANN]: { name: 'ann', trust: 'trusted' } });
    expect(people.remembered).toEqual({ [ANN]: { name: 'ann', trust: 'trusted' } });
    expect(toast).toHaveBeenCalledWith(`ann: ${TRUST_INFO.trusted.label}. ${TRUST_INFO.trusted.detail}`, 'success');
  });

  it('forget removes the saved choice, persists, and clears the level', () => {
    const { store, join, people, save } = setup({ [BOB]: { name: 'bob', trust: 'trusted' }, [ANN]: { name: 'ann', trust: 'ask' } });
    join(peer(BOB));
    expect(store.getState().levels[BOB]).toBe('trusted');
    people.forget(BOB);
    expect(save).toHaveBeenLastCalledWith({ [ANN]: { name: 'ann', trust: 'ask' } });
    expect(store.getState().remembered).toEqual({ [ANN]: { name: 'ann', trust: 'ask' } });
    expect(store.getState().levels[BOB]).toBeUndefined();
    expect(people.remembered).not.toHaveProperty(BOB);
  });
});

describe('trust on all your computers (BLG-1909)', () => {
  const computer = (saved: Settings['people'] = {}) => {
    const { people, store } = setup(saved);
    const sync = new TrustSync(undefined, { people: () => people.remembered, set: (p, l) => people.adopt(p, l), changed: () => undefined });
    people.onChange((c) => sync.note(c));
    sync.start(SELF);
    return { people, store, sync };
  };
  type Computer = ReturnType<typeof computer>;
  const everything = (c: Computer) => c.sync.items([...c.sync.versions().keys()]);
  const meet = (a: Computer, b: Computer): void => {
    const [fromA, fromB] = [everything(a), everything(b)];
    a.sync.take(fromB);
    b.sync.take(fromA);
  };

  it('a block on one blocks on the other; choices made apart about two people are both kept; old ones that differ settle to the stricter', () => {
    const mac = computer({ [BOB]: { name: 'bob', trust: 'blocked' } });
    const mini = computer({ [BOB]: { name: 'bob', trust: 'full' } });
    // They know him by the level chosen in a room too, which wins over the saved one.
    mini.store.dispatch({ type: 'trust_level', peerId: BOB, level: 'full' });
    meet(mac, mini);
    expect([trustOf(mac.store.getState(), BOB), trustOf(mini.store.getState(), BOB)]).toEqual(['blocked', 'blocked']);

    mac.people.setTrust(BOB, 'trusted');
    mini.people.setTrust(ANN, 'full');
    meet(mac, mini);
    for (const c of [mac, mini]) expect([trustOf(c.store.getState(), BOB), trustOf(c.store.getState(), ANN)]).toEqual(['trusted', 'full']);
    expect([...mac.sync.versions()].sort()).toEqual([...mini.sync.versions()].sort());

    // Taken away on one: gone on both, and an old copy doesn't bring it back.
    const old = everything(mini);
    mac.people.forget(ANN);
    meet(mac, mini);
    mac.sync.take(old);
    for (const c of [mac, mini]) expect(c.people.remembered).not.toHaveProperty(ANN);
  });

  it('a friend’s move heard late never undoes a block made since, and losing the settings loses no block', () => {
    const NEW = 'bob-new-id';
    const mac = computer({ [BOB]: { name: 'bob', trust: 'full' }, [ANN]: { name: 'ann', trust: 'blocked' } });
    const mini = computer({ [BOB]: { name: 'bob', trust: 'full' } });
    meet(mac, mini);
    mac.people.movePeer(BOB, NEW);
    mac.people.setTrust(NEW, 'blocked');
    // The mini was off: it moves him from what it has, then the two compare.
    mini.people.movePeer(BOB, NEW);
    meet(mac, mini);
    for (const c of [mac, mini]) {
      expect(trustOf(c.store.getState(), NEW)).toBe('blocked');
      expect(c.people.remembered).not.toHaveProperty(BOB);
    }

    // The settings came back empty (a file that couldn't be read), and then you choose about someone else.
    for (const p of [NEW, ANN]) mac.people.adopt(p, undefined);
    mac.people.setTrust('someone', 'ask');
    meet(mac, mini);
    for (const c of [mac, mini]) expect([trustOf(c.store.getState(), NEW), trustOf(c.store.getState(), ANN)]).toEqual(['blocked', 'blocked']);
  });
});
