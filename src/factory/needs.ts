import type { NeedsYou } from '../companion/protocol.js';
import type { FactoryView } from '../shared/factory.js';

/**
 * What waits for you on the factories you're in, as NeedsYou items (BLG-1569), on the Mac and the
 * phone: a knock on an item of yours (Allow / Not Now), someone asking to join (admins), and a
 * question or approval in a member's item while they're away (admins). Each button calls the factory
 * method on your own Beluga, which passes it to the factory as you. Pure: the factories' views only.
 */

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function factoryNeeds(factories: readonly FactoryView[] | undefined): NeedsYou[] {
  return (factories ?? []).flatMap((f) => {
    const nameOf = (peer: string): string => f.members.find((m) => m.peerId === peer)?.name ?? 'A member';
    const titleOf = (id: string): string => f.items.find((i) => i.item.id === id)?.title ?? 'one of your chats';
    const knocks = f.knocks.map(
      (k): NeedsYou => ({
        id: `factory-knock:${f.id.slice(0, 16)}:${k.item.id}:${k.from}`,
        kind: 'request',
        title: clip(`${nameOf(k.from)} knocks on ${titleOf(k.item.id)}`, 500),
        detail: clip(`On ${f.name}. Allow lets them work on it with you.`, 2000),
        from: clip(nameOf(k.from), 100),
        askedAt: k.at,
        actions: [
          { label: 'Allow', tone: 'main', method: 'factory.knock.answer', args: [f.id, k.item, k.from, true] },
          { label: 'Not Now', tone: 'danger', method: 'factory.knock.answer', args: [f.id, k.item, k.from, false] },
        ],
      }),
    );
    const requests = f.requests.map(
      (r): NeedsYou => ({
        id: `factory-join:${f.id.slice(0, 16)}:${r.peerId}`,
        kind: 'request',
        title: clip(`${r.name} asks to join ${f.name}`, 500),
        detail: 'Allow makes them a member: they see and work on its open chats and worktrees.',
        from: clip(r.name, 100),
        askedAt: r.at,
        actions: [
          { label: 'Allow', tone: 'main', method: 'factory.requests.approve', args: [f.id, r.peerId] },
          { label: 'Not Now', tone: 'danger', method: 'factory.requests.decline', args: [f.id, r.peerId] },
        ],
      }),
    );
    const waiting = (f.waiting ?? []).map((w): NeedsYou => {
      const id = `factory-waits:${f.id.slice(0, 16)}:${w.item.id}`;
      return {
        id,
        kind: 'confirm',
        title: clip(`Waits for ${nameOf(w.owner)}: ${w.title}`, 500),
        detail: clip(`In ${w.in} on ${f.name}. ${nameOf(w.owner)} has been away a while.`, 2000),
        from: clip(f.name, 100),
        actions: [{ label: 'Not Now', tone: 'plain', method: 'needs.dismiss', args: [id] }],
      };
    });
    return [...knocks, ...requests, ...waiting];
  });
}
