import { type ShareLevel, forksAt, grantOfLevel, levelOf, menuLevel, withSecrets } from '@beluga/shared/share-levels.js';
import { cannotTake } from '@beluga/net/mesh/features.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { Avatar, Button } from '../../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { presenceOf } from '@beluga/core/friend-share-people.js';
import { Select } from '../settings-controls.js';
import { Sheet, Tag } from './parts.js';
import { type Access, SecretsSwitch, SharePicker, accessOptions } from './SharePicker.js';
import s from './sharing.module.css';

/**
 * Share with…: a project with friends over the network. Nobody hosts: it shows in each friend's
 * Projects with your avatar, its worktrees under it (new ones too), and stays while either of you
 * is offline. Like a worktree's Share sheet (BLG-1086): pick a friend and they're in, and each row
 * says what they can do, changed or removed in place.
 */
export function ShareProjectSheet({ projectId, close }: { readonly projectId: string; readonly close: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  const grants = useApp((st) => st.projectShares[projectId]);
  const network = useApp((st) => st.network);
  const peers = useApp((st) => st.peers);
  if (!project) return null;
  const friends = network.friends.filter((f) => grants?.[f.peerId]);
  const candidates = network.friends
    .filter((f) => !grants?.[f.peerId])
    .map((f) => {
      const why = cannotTake(f.name, f.beluga, 'share.project', f.online);
      return { peerId: f.peerId, name: f.name, ...(why ? { why } : {}) };
    });
  const none = !network.enabled ? 'Turn on the Beluga network in Settings to share with friends.' : network.friends.length ? 'All your friends have it.' : 'No friends yet.';
  // A project with a folder can be forked a worktree at a time (BLG-1019); one of plain chats can't.
  const forks = Boolean(project.root);
  const set = (peerId: string, access: ShareLevel | 'none'): void => {
    const grant = access === 'none' ? undefined : grantOfLevel(access);
    const done = !grant ? api.sharing.unshareFriend({ peerId, projectId }) : api.sharing.shareWithFriend({ peerId, projectId, role: grant.role, fork: grant.fork });
    void done.catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'warn'));
  };
  return (
    <Sheet
      title={`Share “${project.name}”`}
      subtitle="Friends you add see it in their Projects, with all its worktrees."
      badge={<ProjectIcon id={project.id} name={project.name} size={36} />}
      close={close}
      footer={
        <>
          <span />
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <div className={s.stack}>
        <SharePicker candidates={candidates} onAdd={(peerId) => set(peerId, 'contribute')} none={none} />
        <div className={s.list} role="list" aria-label="Friends with access">
          {friends.map((f) => {
            const grant = grants?.[f.peerId];
            const access: ShareLevel | 'none' = grant ? levelOf(grant.role, grant.fork) : 'none';
            // Worktrees removed since don't count: only the ones they can still open.
            const only = grant?.only?.filter((id) => project.workspaces.some((w) => w.id === id && !w.archived));
            const presence = presenceOf({ network, peers }, f.peerId);
            return (
              <div key={f.peerId} role="listitem" className={s.item}>
                <Avatar name={f.name} id={f.peerId} size={24} />
                <span className={s.itemText}>
                  <span className={s.itemTitle}>
                    {f.name} {presence.state === 'online' ? null : <Tag tone="muted">{presence.label}</Tag>} {only ? <Tag>{only.length === 1 ? 'one worktree' : only.length ? `${only.length} worktrees` : 'no worktrees now'}</Tag> : null}
                  </span>
                </span>
                {access !== 'none' && forksAt(access) ? <SecretsSwitch name={f.name} on={access === 'secrets'} onChange={(on) => set(f.peerId, on ? 'secrets' : 'fork')} /> : null}
                <Select<Access> label={`Access for ${f.name}`} value={access === 'none' ? 'none' : menuLevel(access)} options={accessOptions(forks)} onChange={(a) => set(f.peerId, a === 'none' ? 'none' : withSecrets(a, access === 'secrets'))} />
              </div>
            );
          })}
        </div>
      </div>
    </Sheet>
  );
}
