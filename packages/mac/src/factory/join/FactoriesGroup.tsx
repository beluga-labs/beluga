import { useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Button, IconButton } from '../../components/ui.js';
import { Group } from '../../dialogs/settings-controls.js';
import { toast, useBeluga } from '../../lib/beluga.js';
import { useActions } from '../../lib/actions.js';
import { openFactoryPage } from '../page/open.js';
import { AvatarStack } from '../../network/Avatars.js';
import { refreshFactories, useFactories } from './factories.js';
import { factoryLine, roleWord } from './factory-words.js';
import { openFactoryJoin } from './join-sheet.js';
import { SetUpFactory } from './SetUpFactory.js';
import c from '../../machines/machines.module.css';
import f from './factory.module.css';

/**
 * Settings › Your Computers › Factories (BLG-1527): each factory you're in, with its icon, name, your
 * role, its members and its line; Leave… behind its •••. Join… and Set Up… behind New…. Not drawn at
 * all while you're in no factory (the ways in then are Add a Computer › ••• and an invite).
 * Not in the settings search for the same reason: a Beluga in no factory finds nothing of it.
 */
export function FactoriesGroup() {
  const factories = useFactories();
  const [setUp, setSetUp] = useState(false);
  if (!factories.length) return null;
  const more: ActionItem[] = [
    { label: 'Join a Factory…', icon: 'plus', onSelect: () => openFactoryJoin() },
    { label: 'Set Up a Factory…', icon: 'factory', onSelect: () => setSetUp(true) },
  ];
  return (
    <Group title="Factories">
      <div className={c.head}>
        <div className={c.headText}>Computers your team works on together. Everyone sees their chats, plans and queue, unless an item is Claimed or Private.</div>
        <ActionsDropdown items={more}>
          <Button icon="plus">New…</Button>
        </ActionsDropdown>
      </div>
      {setUp ? <SetUpFactory onBack={() => setSetUp(false)} /> : null}
      {factories.map((x) => (
        <FactoryRow key={x.id} factory={x} />
      ))}
    </Group>
  );
}

function FactoryRow({ factory }: { readonly factory: FactoryView }) {
  const { home: client, ui } = useBeluga();
  const actions = useActions();
  const [leaving, setLeaving] = useState(false);
  const leave = (): void => {
    setLeaving(false);
    void client.call('factory.leave', factory.id).then(
      () => refreshFactories(client).then(() => toast(client, `You left ${factory.name}.`, 'success')),
      (err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'),
    );
  };
  return (
    <div className={c.computer} data-factory={factory.id}>
      <span className={f.mark}>
        <Icon name="factory" size={18} />
      </span>
      <div className={c.main}>
        <div className={c.nameLine}>
          <span className={c.name} role="button" tabIndex={0} title={`Open ${factory.name}`} onClick={() => openFactoryPage(actions, ui, factory.id)} onKeyDown={(e) => (e.key === 'Enter' ? openFactoryPage(actions, ui, factory.id) : undefined)}>
            {factory.name}
          </span>
          <span className={c.kind}>{roleWord(factory.you.role)}</span>
        </div>
        <div className={c.kind}>{factoryLine(factory)}</div>
      </div>
      <div className={c.side}>
        <AvatarStack people={factory.members} size={20} />
        <Button size="small" onClick={() => openFactoryPage(actions, ui, factory.id)}>
          Open
        </Button>
        <ActionsDropdown items={[{ label: `Leave ${factory.name}…`, icon: 'x', danger: true, onSelect: () => setLeaving(true) }]}>
          <IconButton icon="more" label={`More for ${factory.name}`} />
        </ActionsDropdown>
      </div>
      {leaving ? (
        <Alert
          title={`Leave ${factory.name}?`}
          message="You stop seeing its chats, plans and queue, and your work there stops. A teammate can invite you again."
          tone="danger"
          confirm={{ label: 'Leave', destructive: true, onClick: leave }}
          onCancel={() => setLeaving(false)}
        />
      ) : null}
    </div>
  );
}
