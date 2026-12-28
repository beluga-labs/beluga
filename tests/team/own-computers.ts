import { EventEmitter } from 'node:events';
import { AccountSync } from '../../src/net/mesh/account-sync.js';
import { Store, initialState } from '../../src/core/store.js';
import type { TeamMesh } from '../../src/core/team/service.js';
import type { OwnMessage } from '../../src/core/team/service-types.js';
import type { Project } from '../../src/workspaces/types.js';

/** Several computers of one person, and a friend's Mac, linked as a test says: no network. */

export const YOU = 'y'.repeat(32);
export const FRIEND = 'f'.repeat(32);
export const FRIEND2 = 'g'.repeat(32);
export const API = 'github.com/acme/api';
export const WEB = 'github.com/acme/web';

/** Your computers, linked to each other as the test says (your own links: stores and messages). */
export class Home {
  readonly computers = new Map<string, Computer>();
  private readonly links = new Set<string>();
  linked(a: string, b: string): boolean {
    return this.links.has([a, b].sort().join('|'));
  }
  link(a: Computer, b: Computer): void {
    this.links.add([a.deviceAddress, b.deviceAddress].sort().join('|'));
    a.account.peerUp(b.deviceAddress);
    b.account.peerUp(a.deviceAddress);
  }
  unlink(a: Computer, b: Computer): void {
    this.links.delete([a.deviceAddress, b.deviceAddress].sort().join('|'));
    a.account.peerDown(b.deviceAddress);
    b.account.peerDown(a.deviceAddress);
  }
}

/** A friend's Mac: its best link to you lands on one computer of yours (`lands`). */
export class FriendMac extends EventEmitter implements TeamMesh {
  readonly peerId = FRIEND;
  lands: Computer | undefined;
  isFriend = (p: string): boolean => p === YOU;
  isLinked = (p: string): boolean => p === YOU && Boolean(this.lands);
  nameFor = (p: string): string => p.slice(0, 4);
  belugaOf = (): undefined => undefined;
  offer = (): void => undefined;
  sendTeam(_p: string, payload: unknown): boolean {
    const to = this.lands;
    if (!to) return false;
    setImmediate(() => to.emit('team', FRIEND, payload));
    return true;
  }
}

/** One computer of yours: friends are offline (what they'd get waits in the outbox), unless one is linked to it. */
export class Computer extends EventEmitter implements TeamMesh {
  readonly peerId = YOU;
  readonly account: AccountSync;
  friend: FriendMac | undefined;
  constructor(
    readonly deviceAddress: string,
    private readonly home: Home,
  ) {
    super();
    home.computers.set(deviceAddress, this);
    this.account = new AccountSync({
      send: (peer, frame) =>
        setImmediate(() => {
          if (home.linked(deviceAddress, peer)) home.computers.get(peer)?.account.handle(deviceAddress, frame);
        }),
    });
  }
  isFriend = (p: string): boolean => p === FRIEND || p === FRIEND2;
  isLinked = (p: string): boolean => p === FRIEND && Boolean(this.friend);
  nameFor = (p: string): string => (p === YOU ? 'Kay' : p.slice(0, 4));
  belugaOf = (): undefined => undefined;
  offer = (): void => undefined;
  sendTeam(p: string, payload: unknown): boolean {
    const to = this.friend;
    if (p !== FRIEND || !to) return false;
    setImmediate(() => to.emit('team', YOU, payload));
    return true;
  }
  sendOwn(channel: string, payload: unknown, to?: string): number {
    const targets = [...this.home.computers.keys()].filter((a) => a !== this.deviceAddress && this.home.linked(this.deviceAddress, a) && (!to || a === to));
    for (const a of targets) setImmediate(() => this.home.computers.get(a)?.emit('own', { from: this.deviceAddress, channel, payload } satisfies OwnMessage));
    return targets.length;
  }
  ownDevices(): Array<{ address: string; self: boolean; linked: boolean }> {
    return [...this.home.computers.keys()].map((address) => ({ address, self: address === this.deviceAddress, linked: address === this.deviceAddress || this.home.linked(this.deviceAddress, address) }));
  }
}

export function storeWith(projects: Array<{ id: string; name: string }>): Store {
  const store = new Store(initialState('test', 'ask'));
  store.dispatch({ type: 'projects', projects: projects.map((p) => ({ ...p, root: `/tmp/${p.name}`, base: 'origin/main', workspaces: [] }) as unknown as Project) });
  store.dispatch({ type: 'identity', selfId: YOU, isHost: false });
  return store;
}

export const repoOf = (store: Store) => async (id: string) => {
  const name = store.getState().projects.find((p) => p.id === id)?.name;
  if (!name) return undefined;
  return { host: 'github.com', owner: 'acme', repo: name, url: `https://github.com/acme/${name}` };
};

export const me = { kind: 'person' as const, id: YOU, name: 'Kay' };
