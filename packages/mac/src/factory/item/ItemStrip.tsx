import { useState } from 'react';
import type { Access } from '@beluga/shared/factory.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown } from '../../components/SpecMenu.js';
import type { IconName } from '../../components/Icon.js';
import { Avatar, Button, IconButton, Tip } from '../../components/ui.js';
import { nameIn, useFactoryCall } from '../page/use-factory-call.js';
import { type AccessSide, accessControl, accessMenu } from './access-menu.js';
import { NightLine, nightMenu } from './night.js';
import { takeOverMenu } from './take-over.js';
import { PickUpStrip, usePickUp } from './PickUpStrip.js';
import { type FactoryItemHere, useFactoryItem } from './use-factory-item.js';
import i from './item.module.css';

/**
 * Above a chat on a factory (BLG-1529): whose it is, its Open, Claimed or Private (a menu for its
 * owner and admins, read-only for others) and the knocks waiting on it (Allow or Not Now). Nothing
 * on your own computers' work.
 */

const ACCESS_ICON: Readonly<Record<Access, IconName>> = { open: 'globe', claimed: 'hand', private: 'lock' };

export function FactoryItemStrip() {
  const here = useFactoryItem();
  return here ? <Either here={here} /> : null;
}

/** Your work it ran while you were away shows Ready to pick up in its place (BLG-1617). */
function Either({ here }: { readonly here: FactoryItemHere }) {
  const pickUp = usePickUp(here.factory, here.item.item.id);
  return pickUp && here.mine ? <PickUpStrip factory={here.factory} pickUp={pickUp} /> : <Strip here={here} />;
}

function Strip({ here }: { readonly here: FactoryItemHere }) {
  const { factory, item, mine } = here;
  const call = useFactoryCall();
  const owner = nameIn(factory, item.owned.owner);
  // Its owner answers knocks; so may an admin (the factory sends admins every knock: BLG-1572).
  const knocks = mine || factory.you.role === 'admin' ? factory.knocks.filter((k) => k.item.kind === item.item.kind && k.item.id === item.item.id) : [];
  // Unattended (its owner) and Take Over (its owner, or whom they let in): one ••• (BLG-1541).
  const more = [...(mine ? nightMenu(factory, item, call) : []), ...(mine || (here.you !== undefined && item.owned.letIn.includes(here.you)) ? takeOverMenu(factory, item, call) : [])];
  const setAccess = (access: Access): void => void call('factory.access.set', [factory.id, item.item, access], access === 'private' ? 'Private now: only you see it.' : undefined);
  return (
    <div className={i.strip} data-factory-owner={item.owned.owner}>
      <Avatar name={owner} id={item.owned.owner} size={20} />
      <span className={i.words}>
        {mine ? 'Yours' : `${owner}’s`} on {factory.name}
      </span>
      <span className={i.grow} />
      <AccessControl side={{ factory, item, you: here.you }} onSet={setAccess} />
      <NightLine ended={item.ended} />
      {more.length ? (
        <ActionsDropdown items={more}>
          <IconButton icon="more" label="Unattended and Take Over" />
        </ActionsDropdown>
      ) : null}
      {knocks.map((k) => (
        <KnockAsk key={k.from} name={nameIn(factory, k.from)} onAnswer={(allow) => void call('factory.knock.answer', [factory.id, item.item, k.from, allow], allow ? `${nameIn(factory, k.from)} can work on it now.` : undefined)} />
      ))}
    </div>
  );
}

/** Open, Claimed or Private: a menu of the three for its owner and admins; for anyone else a label whose tooltip says why. */
function AccessControl({ side, onSet }: { readonly side: AccessSide; readonly onSet: (access: Access) => void }) {
  const control = accessControl(side);
  const icon = ACCESS_ICON[control.access];
  if (!control.mayChange) {
    return (
      <Tip label={control.tip}>
        <span className={i.badge} data-access={control.access} aria-label={`${control.label}. ${control.tip}`}>
          {control.label}
        </span>
      </Tip>
    );
  }
  return (
    <ActionsDropdown items={accessMenu(control.access, onSet)}>
      <Tip label={control.tip}>
        <Button size="small" icon={icon} data-access={control.access} aria-label={`Who may work on it: ${control.label}`}>
          {control.label}
          <Icon name="chevronDown" size={10} />
        </Button>
      </Tip>
    </ActionsDropdown>
  );
}

function KnockAsk({ name, onAnswer }: { readonly name: string; readonly onAnswer: (allow: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const answer = (allow: boolean): void => {
    setBusy(true);
    onAnswer(allow);
  };
  return (
    <span className={i.knock} role="group" aria-label={`${name} knocked`}>
      <Icon name="hand" size={12} />
      {name} knocked
      <Button size="small" disabled={busy} onClick={() => answer(false)}>
        Not Now
      </Button>
      <Button size="small" variant="primary" disabled={busy} onClick={() => answer(true)}>
        Allow
      </Button>
    </span>
  );
}
