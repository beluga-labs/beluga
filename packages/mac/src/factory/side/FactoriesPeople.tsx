import * as Popover from '@radix-ui/react-popover';
import { useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Icon } from '../../components/Icon.js';
import { cx } from '../../components/ui.js';
import { Action } from '../../dialogs/native/PersonCards.js';
import { Tag } from '../../dialogs/native/parts.js';
import { Row } from '../../layout/sidebar-parts.js';
import { useBeluga } from '../../lib/beluga.js';
import { PersonAvatar, PresenceDot } from '../../network/Avatars.js';
import { useFactories } from '../join/factories.js';
import { factoryLine, roleWord } from '../join/factory-words.js';
import { InviteSheet } from '../page/InviteSheet.js';
import { openFactorySettings } from '../settings/open-settings.js';
import { showFactoryWork } from '../sidebar/show-work.js';
import p from '../../dialogs/native/person.module.css';

/**
 * A factory in People (BLG-1588): one row under your friends, with its mark and its members' presence.
 * A click opens its card where a friend's opens: who is in it and who is online, Invite, Show Its Work
 * and Open Settings. Members are managed in Settings, not here. Nothing while you're in no factory.
 */
export function FactoriesPeople() {
  const factories = useFactories();
  if (!factories.length) return null;
  return (
    <div role="group" aria-label="Factories">
      {factories.map((f) => (
        <FactoryPeopleRow key={f.id} factory={f} />
      ))}
    </div>
  );
}

function FactoryPeopleRow({ factory }: { readonly factory: FactoryView }) {
  const [open, setOpen] = useState(false);
  const [inviting, setInviting] = useState(false);
  const online = factory.members.filter((m) => m.online).length;
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Anchor asChild>
          <Row
            icon={<Icon name="factory" size={14} />}
            label={factory.name}
            detail={`${factory.name}, your team’s factory: ${online} of ${factory.members.length} online`}
            aria-label={`${factory.name}, ${online} of ${factory.members.length} online`}
            data-factory-people={factory.id}
            selected={open}
            trailing={
              <span style={{ display: 'inline-flex', gap: 2 }}>
                {factory.members.slice(0, 4).map((m) => (
                  <PersonAvatar key={m.peerId} name={m.name} id={m.peerId} state={m.online ? 'online' : 'offline'} size={14} />
                ))}
              </span>
            }
            onClick={() => setOpen((v) => !v)}
          />
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content className={p.card} side="right" align="start" sideOffset={10} collisionPadding={12} aria-label={factory.name} data-factory-card={factory.id} onOpenAutoFocus={(e) => e.preventDefault()}>
            <Popover.Arrow className={p.arrow} width={14} height={7} />
            <FactoryCard factory={factory} close={() => setOpen(false)} invite={() => (setOpen(false), setInviting(true))} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {inviting ? <InviteSheet factory={factory} close={() => setInviting(false)} /> : null}
    </>
  );
}

function FactoryCard({ factory, close, invite }: { readonly factory: FactoryView; readonly close: () => void; readonly invite: () => void }) {
  const { ui } = useBeluga();
  const online = factory.members.filter((m) => m.online).length;
  const members = [...factory.members].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return (
    <>
      <div className={p.head}>
        <span style={{ width: 56, height: 56, display: 'grid', placeItems: 'center', borderRadius: 14, background: 'var(--bg-sunken)', color: 'var(--text-2)', flex: 'none' }}>
          <Icon name="factory" size={28} />
        </span>
        <div className={p.who}>
          <div className={p.name}>{factory.name}</div>
          <div className={p.tags}>
            <Tag tone="muted">{roleWord(factory.you.role)}</Tag>
          </div>
          <div className={cx(p.line, p.presence)}>
            <PresenceDot state={factory.online ? 'online' : 'offline'} size={8} />
            {online} of {factory.members.length} online
          </div>
          <div className={p.line}>{factoryLine(factory)}</div>
        </div>
      </div>
      <div className={p.actions}>
        {factory.you.role === 'admin' ? <Action icon="plus" label="Invite" onClick={invite} /> : null}
        <Action icon="rows" label="Show Its Work" onClick={() => (close(), showFactoryWork(ui, factory.id))} />
        <Action icon="gear" label="Open Settings" onClick={() => (close(), openFactorySettings(ui, factory.id))} />
      </div>
      <div className={p.block}>
        <div className={p.blockLabel}>People</div>
        {members.map((m) => (
          <div key={m.peerId} className={cx(p.line, p.presence)} data-card-member={m.peerId}>
            <PresenceDot state={m.online ? 'online' : 'offline'} size={7} />
            {m.name}
          </div>
        ))}
      </div>
    </>
  );
}
