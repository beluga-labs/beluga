import type { FriendAsk } from '../net/mesh/friend-asks.js';
import type { Mesh } from '../net/mesh/mesh.js';
import { friendOfferDeclined, keepFriendOffer } from './friend-offers.js';
import { watchNetwork } from './network.js';
import type { NoticeEvent } from './notify.js';
import type { Store } from './store.js';

/**
 * Friend requests over the network, for the daemon (BLG-1041, BLG-1042): ones that come in are kept
 * and shown like a room's (a NeedsYou, on the phone too), a Not Now from someone you asked ends your
 * Asked, a request that waited for someone to come online keeps your Asked going once it's sent
 * (BLG-1080), and your friend search settings go to your friends' Macs (net/mesh/friend-asks.ts).
 */

export interface FriendAsksHost {
  readonly session: object;
  readonly store: Store;
  notify?(event: NoticeEvent): void;
}

/** Hear one mesh's friend requests and keep its search settings in step with yours: → stop. */
export function attachFriendAsks(host: Omit<FriendAsksHost, 'session'>, mesh: Mesh): () => void {
  const { store } = host;
  const onAsk = (ask: FriendAsk): void =>
    keepFriendOffer(host, { from: ask.from, name: ask.name, link: ask.link, expiresAt: ask.expiresAt, net: true, ...(ask.via ? { friend: ask.via } : {}) }, mesh);
  const onNo = (peerId: string): void => friendOfferDeclined(store, peerId);
  // A request that waited for them went out: Asked now lasts as long as its invitation (BLG-1080).
  const onSent = ({ peerId, expiresAt }: { peerId: string; expiresAt: number }): void => {
    const was = store.getState().network.offers?.find((o) => o.peerId === peerId && o.dir === 'out');
    store.dispatch({ type: 'net_offer', offer: { peerId, name: was?.name ?? mesh.nameFor(peerId).slice(0, 64), dir: 'out', at: was?.at ?? Date.now(), expiresAt } });
  };
  // Requests still waiting from before a restart show as Asked again.
  for (const w of mesh.asks.pending()) {
    if (!store.getState().network.offers?.some((o) => o.peerId === w.peerId && o.dir === 'out')) {
      store.dispatch({ type: 'net_offer', offer: { peerId: w.peerId, name: w.name, dir: 'out', at: w.since, expiresAt: w.expiresAt, waiting: true } });
    }
  }
  mesh.on('friendAsk', onAsk);
  mesh.on('friendNo', onNo);
  mesh.on('friendAskSent', onSent);
  let said = '';
  const settings = (): void => {
    const { findable, friendSearch } = store.getState().prefs;
    const now = `${findable !== false}:${friendSearch !== false}`;
    if (now === said) return;
    said = now;
    mesh.setFinding({ answer: friendSearch !== false, findable: findable !== false });
  };
  settings();
  const unsubscribe = store.subscribe(settings);
  return () => {
    mesh.off('friendAsk', onAsk);
    mesh.off('friendNo', onNo);
    mesh.off('friendAskSent', onSent);
    unsubscribe();
  };
}

/** For the daemon: whenever the network is on. */
export function launchFriendAsks(host: FriendAsksHost): () => void {
  let detach: (() => void) | undefined;
  const off = watchNetwork(host.session, (service) => {
    detach?.();
    detach = service ? attachFriendAsks(host, service.mesh) : undefined;
  });
  return () => {
    off();
    detach?.();
  };
}
