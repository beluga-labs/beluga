import type { Toast } from '@beluga/core/store.js';
import { placeOf } from '@beluga/core/triage/model.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { showUndo } from './undo.js';

/** Undo of an archive, on the computer (`client`) that has the chats and worktrees. */

/** The daemon's "Archived…" for an archive you asked for: the Undo bar offers to restore it. */
export function followArchive(client: SocketClient, toast: Toast | undefined): void {
  if (toast?.undo?.kind !== 'restore_ws') return;
  const { id } = toast.undo;
  const name = find(client, id)?.name;
  offerRestore(client, [id], name ? `Archived ${name}` : 'Archived');
}

/** Call it right after the archive: where each chat sat (Settled, Later) is read now, as a restore puts it in the Inbox. */
export function offerRestore(client: SocketClient, ids: readonly string[], text: string): void {
  const { triage } = client.store.getState();
  const places = ids.map((id) => ({ id, place: placeOf(triage[`ws:${id}`]) }));
  const restore = async (): Promise<void> => {
    for (const { id, place } of places) {
      await client.api.workspaces.restore(id);
      // It couldn't come back: the daemon said why.
      if (find(client, id)?.archived) continue;
      if (Object.keys(place).length) await client.api.triage.restore(`ws:${id}`, place);
    }
  };
  // A call that fails says so itself (the client's error toast).
  showUndo(text, () => void restore().catch(() => undefined), { bar: true });
}

const find = (client: SocketClient, id: string) => client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
