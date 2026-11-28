import type { Mesh } from '../../net/mesh/mesh.js';

/**
 * The old main channel ("kay’s friends", BLG-1038): Beluga used to make one group with all your
 * friends and add every new friend to it, so your friends saw each other just because they knew
 * you. There's no such channel any more: channels are made by hand, with whom you choose.
 *
 * One you still have is retired once, when the network starts: nothing ever said in it (no
 * messages, no files), and it's yours to close (you're an admin in it), it's closed for everyone
 * (each member is taken out, then you leave, and each of them hears it from your Mac: a channel
 * you're no longer in, with nothing in it, isn't shown). One that was used stays, as an ordinary channel.
 */

/** What retiring it did: closed for everyone, kept as an ordinary channel, or there was none. */
export type Retired = 'closed' | 'kept' | 'none';

type RetireMesh = Pick<Mesh, 'summary' | 'groupHistory' | 'closeGroup'>;

export function retireMainChannel(mesh: RetireMesh, groupId: string | undefined): Retired {
  if (!groupId) return 'none';
  const group = mesh.summary().groups.find((g) => g.id === groupId);
  if (!group) return 'none';
  if (!group.active || !group.admin || mesh.groupHistory(groupId, { limit: 1 }).length) return 'kept';
  mesh.closeGroup(groupId);
  return 'closed';
}
