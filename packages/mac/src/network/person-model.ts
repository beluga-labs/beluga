import type { ProjectTeam } from '../../../../src/core/team/model.js';
import type { FriendOfferView, FriendView, GroupView, PersonView } from '../../../../src/net/mesh/views.js';

/**
 * How you know someone whose name or avatar you clicked (BLG-1041), so their card can offer what's
 * left to do: a friend, someone in one of your channels, or someone on a team you're on. Pure, so
 * it's tested on its own (tests/mac-person-model.test.ts).
 */
export type Known =
  | { readonly kind: 'friend' | 'channel'; readonly person: PersonView }
  | { readonly kind: 'team'; readonly peerId: string; readonly name: string; readonly projectId: string; readonly repo: string };

export interface KnownState {
  readonly friends: readonly FriendView[];
  readonly groups: readonly GroupView[];
  readonly teams: Readonly<Record<string, ProjectTeam | undefined>>;
}

/** A friend first, then a member of a channel you're in, then a teammate (through the team you share). */
export function knownPerson(state: KnownState, peerId: string, selfId: string | undefined): Known | undefined {
  if (!peerId || peerId === selfId) return undefined;
  const friend = state.friends.find((f) => f.peerId === peerId);
  if (friend) return { kind: 'friend', person: friend };
  for (const g of state.groups) {
    const m = g.members.find((x) => x.peerId === peerId && !x.self);
    if (m) return { kind: 'channel', person: m };
  }
  for (const t of Object.values(state.teams)) {
    const m = t?.mates.find((x) => x.peerId === peerId);
    if (t && m) return { kind: 'team', peerId, name: m.name, projectId: t.projectId, repo: t.repo };
  }
  return undefined;
}

/** Where a friend request with them stands: they asked you, you asked them, or neither. */
export function requestWith(offers: readonly FriendOfferView[] | undefined, peerId: string, now = Date.now()): 'theyAsked' | 'asked' | undefined {
  const live = (offers ?? []).filter((o) => o.peerId === peerId && o.expiresAt > now);
  if (live.some((o) => o.dir === 'in')) return 'theyAsked';
  if (live.some((o) => o.dir === 'out')) return 'asked';
  return undefined;
}

/** The tag under their name on the card. */
export function knownTag(known: Known): string {
  if (known.kind === 'team') return `On the ${known.repo} team`;
  return known.kind === 'friend' ? 'Friend' : 'In your channel';
}
