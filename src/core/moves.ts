import type { People } from './people.js';
import { friendSharesOf } from './friend-share/launch.js';
import { whalesOf } from './friend-share/whales.js';
import { gatewayOf } from './gateway/registry.js';
import { watchNetwork } from './network.js';
import type { Session } from './session.js';

/**
 * Friends whose identity moved (BLG-1477, net/mesh/moves.ts): whenever the network is on, what this
 * computer keeps under their old id follows them to the new one: the trust level you chose, your
 * rules and tasks between you, projects, folders and whales shared either way. Their record and chat
 * move in the mesh itself; team links, tasks and plans in core/team/launch.ts. Moves this computer
 * took before are gone over at each start (BLG-1911): each step does nothing the second time.
 */
export function launchMoves(host: { readonly session: Session; readonly people: People }): () => void {
  const { session, people } = host;
  let detach: (() => void) | undefined;
  const move = ({ from, to }: { readonly from: string; readonly to: string }): void => {
    people.movePeer(from, to);
    gatewayOf(session)?.movePeer(from, to);
    friendSharesOf(session)?.movePeer(from, to);
    whalesOf(session)?.movePeer(from, to);
    session.workspaces?.manager.moveCopiedFrom(from, to);
  };
  const off = watchNetwork(session, (service) => {
    detach?.();
    detach = undefined;
    if (!service) return;
    const { mesh } = service;
    mesh.on('moved', move);
    // Once the others that watch the network have started.
    const again = setImmediate(() => mesh.movedFriends().forEach(move));
    detach = () => {
      clearImmediate(again);
      mesh.off('moved', move);
    };
  });
  return () => {
    off();
    detach?.();
  };
}
