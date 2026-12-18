import { useState } from 'react';
import { type FactoryView, type Member, mayChangeRole } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Button, IconButton } from '../../components/ui.js';
import { useClock } from '../../lib/window-active.js';
import { PersonAvatar } from '../../network/Avatars.js';
import { roleWord } from '../join/factory-words.js';
import { InviteSheet } from './InviteSheet.js';
import { howLong } from './page-model.js';
import { useFactoryCall } from './use-factory-call.js';
import p from './page.module.css';

/**
 * The factory's people (BLG-1528): members with their role, online, and what they run and have
 * queued. Invite People… is the one main action here. Admins answer join requests, change roles and
 * remove members.
 */
export function PeopleTab({ factory, you }: { readonly factory: FactoryView; readonly you: string | undefined }) {
  const call = useFactoryCall();
  const now = useClock(true, 30_000);
  const [inviting, setInviting] = useState(false);
  const admin = factory.you.role === 'admin';
  return (
    <div className={p.stack}>
      <div className={p.bar}>
        <span className={p.dim}>{admin ? 'Invite teammates; each gets the invite in a message.' : 'Admins invite people and answer join requests.'}</span>
        <span className={p.grow} />
        {admin ? (
          <Button variant="primary" icon="plus" onClick={() => setInviting(true)}>
            Invite People…
          </Button>
        ) : null}
      </div>
      {admin && factory.requests.length ? (
        <div className={p.section}>
          <div className={p.sectionTitle}>Asking to join</div>
          <div className={p.list} role="list" aria-label="Asking to join">
            {factory.requests.map((r) => (
              <div key={r.peerId} className={p.row} role="listitem" data-join-request={r.peerId}>
                <PersonAvatar name={r.name} id={r.peerId} size={26} />
                <span className={p.rowText}>
                  <span className={p.rowTitle}>{r.name}</span>
                  <span className={p.dim}>asked {howLong(r.at, now)} ago</span>
                </span>
                <Button size="small" onClick={() => void call('factory.requests.decline', [factory.id, r.peerId], `Declined ${r.name}.`)}>
                  Decline
                </Button>
                <Button size="small" variant="primary" onClick={() => void call('factory.requests.approve', [factory.id, r.peerId], `${r.name} is in ${factory.name} now.`)}>
                  Approve
                </Button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div className={p.section}>
        <div className={p.sectionTitle}>Members</div>
        <div className={p.list} role="list" aria-label="Members">
          {factory.members.map((m) => (
            <MemberRow key={m.peerId} factory={factory} member={m} you={you} />
          ))}
        </div>
      </div>
      {inviting ? <InviteSheet factory={factory} close={() => setInviting(false)} /> : null}
    </div>
  );
}

const workLine = (m: Member): string => {
  const parts = [m.running ? `${m.running} running` : '', m.queued ? `${m.queued} queued` : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Nothing running';
};

function MemberRow({ factory, member, you }: { readonly factory: FactoryView; readonly member: Member; readonly you: string | undefined }) {
  const call = useFactoryCall();
  const [removing, setRemoving] = useState(false);
  const isYou = member.peerId === you;
  const to = member.role === 'admin' ? 'member' : 'admin';
  const menu: ActionItem[] = [
    {
      label: to === 'admin' ? 'Make Admin' : 'Make Member',
      icon: 'person',
      disabled: !mayChangeRole(factory, member.peerId, to),
      ...(mayChangeRole(factory, member.peerId, to) ? {} : { hint: 'A factory keeps at least one admin' }),
      onSelect: () => void call('factory.members.setRole', [factory.id, member.peerId, to]),
    },
    ...(isYou ? [] : [{ label: `Remove ${member.name}…`, icon: 'x' as const, danger: true, separate: true, onSelect: () => setRemoving(true) }]),
  ];
  return (
    <div className={p.row} role="listitem" data-member={member.peerId}>
      <PersonAvatar name={member.name} id={member.peerId} state={member.online ? 'online' : 'offline'} size={26} />
      <span className={p.rowText}>
        <span className={p.rowTitle}>
          {member.name}
          {isYou ? ' (you)' : ''}
        </span>
        <span className={p.dim}>
          {member.online ? 'Online' : 'Offline'} · {workLine(member)}
        </span>
      </span>
      <span className={p.badge}>{roleWord(member.role)}</span>
      {factory.you.role === 'admin' ? (
        <ActionsDropdown items={menu}>
          <IconButton icon="more" label={`More for ${member.name}`} />
        </ActionsDropdown>
      ) : null}
      {removing ? (
        <Alert
          title={`Remove ${member.name} from ${factory.name}?`}
          message="Their chats and work there stay; they no longer see the factory. An admin can invite them again."
          tone="danger"
          confirm={{ label: 'Remove', destructive: true, onClick: () => (setRemoving(false), void call('factory.members.remove', [factory.id, member.peerId], `${member.name} was removed.`)) }}
          onCancel={() => setRemoving(false)}
        />
      ) : null}
    </div>
  );
}
