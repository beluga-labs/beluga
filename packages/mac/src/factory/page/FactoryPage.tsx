import { useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { IconButton, Segmented } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { AvatarStack } from '../../network/Avatars.js';
import { useFactories } from '../join/factories.js';
import { factoryLine, roleWord } from '../join/factory-words.js';
import { FactorySheets, type FactorySheet } from './FactorySheets.js';
import { HealthLine } from './upkeep.js';
import { LockNote } from './lock.js';
import { FilesTab } from './FilesTab.js';
import { ItemsTab } from './ItemsTab.js';
import { type FactoryTab, TABS, TAB_LABELS } from './page-model.js';
import { PeopleTab } from './PeopleTab.js';
import { QueueTab } from './QueueTab.js';
import { slackMenuItem } from './slack.js';
import { useFactoryCall, useYouIn } from './use-factory-call.js';
import p from './page.module.css';

/**
 * A factory's page (BLG-1528): one place where the whole team sees what the factory does. Chats
 * first, then Plans, Sentinels, Queue, Files and People. Admins manage it behind •••.
 */
export function FactoryPage({ id, tab }: { readonly id: string; readonly tab?: FactoryTab | undefined }) {
  const factory = useFactories().find((x) => x.id === id);
  if (!factory)
    return (
      <div className={p.page}>
        <div className={p.inner}>
          <div className={p.empty}>You aren’t in this factory any more.</div>
        </div>
      </div>
    );
  return <Page key={factory.id} factory={factory} tab={tab ?? 'chats'} />;
}

function Page({ factory, tab: first }: { readonly factory: FactoryView; readonly tab: FactoryTab }) {
  const [tab, setTab] = useState<FactoryTab>(first);
  const you = useYouIn(factory);
  const waiting = factory.queue.filter((q) => q.state === 'queued' || q.state === 'running').length;
  return (
    <div className={p.page} data-factory-page={factory.id}>
      <div className={p.inner}>
        <header className={p.head}>
          <span className={p.mark}>
            <Icon name="factory" size={22} />
          </span>
          <span className={p.headText}>
            <span className={p.title}>{factory.name}</span>
            <span className={p.dim}>
              {roleWord(factory.you.role)} · {factoryLine(factory)}
            </span>
          </span>
          <HealthLine factory={factory} />
          <AvatarStack people={factory.members} size={24} />
          <FactoryMenu factory={factory} />
        </header>
        <LockNote factory={factory} />
        <Segmented
          label="Factory"
          value={tab}
          onChange={setTab}
          options={TABS.map((t) => ({ value: t, label: TAB_LABELS[t], ...(t === 'queue' && waiting ? { count: waiting } : t === 'people' && factory.requests.length ? { count: factory.requests.length } : {}) }))}
        />
        {tab === 'chats' || tab === 'plans' || tab === 'sentinels' ? <ItemsTab key={tab} factory={factory} tab={tab} you={you} /> : null}
        {tab === 'queue' ? <QueueTab factory={factory} you={you} /> : null}
        {tab === 'files' ? <FilesTab factory={factory} /> : null}
        {tab === 'people' ? <PeopleTab factory={factory} you={you} /> : null}
      </div>
    </div>
  );
}

function FactoryMenu({ factory }: { readonly factory: FactoryView }) {
  const call = useFactoryCall();
  const actions = useActions();
  const [sheet, setSheet] = useState<FactorySheet>();
  const [leaving, setLeaving] = useState(false);
  const admin = factory.you.role === 'admin';
  const items: ActionItem[] = [
    ...(admin
      ? [
          { label: 'Its Own Sign-Ins and Models…', icon: 'key' as const, onSelect: () => setSheet('runners') },
          { label: 'How Much Runs at Once…', icon: 'gauge' as const, onSelect: () => setSheet('limits') },
          { label: 'Upkeep…', icon: 'wrench' as const, onSelect: () => setSheet('upkeep') },
          { label: 'Rename…', icon: 'pencil' as const, onSelect: () => setSheet('rename') },
          slackMenuItem(factory, call),
          { label: `Update Beluga on ${factory.name}`, icon: 'download' as const, onSelect: () => void call('factory.update', [factory.id], `${factory.name} is updating.`) },
        ]
      : []),
    { label: 'My Sign-Ins There…', icon: 'person', separate: admin, onSelect: () => setSheet('signIns') },
    { label: 'Set Up…', icon: 'wrench', onSelect: () => setSheet('setup') },
    { label: 'Mailbox…', icon: 'inbox', onSelect: () => setSheet('mailbox') },
    { label: `Leave ${factory.name}…`, icon: 'x', danger: true, separate: true, onSelect: () => setLeaving(true) },
  ];
  const leave = (): void => {
    setLeaving(false);
    void call('factory.leave', [factory.id], `You left ${factory.name}.`).then(() => actions.run({ type: 'view', view: { kind: 'room' } }));
  };
  return (
    <>
      <ActionsDropdown items={items}>
        <IconButton icon="more" label={`More for ${factory.name}`} />
      </ActionsDropdown>
      {sheet ? <FactorySheets factory={factory} sheet={sheet} close={() => setSheet(undefined)} /> : null}
      {leaving ? (
        <Alert
          title={`Leave ${factory.name}?`}
          message="You stop seeing its chats, plans and queue, and your work there stops. A teammate can invite you again."
          tone="danger"
          confirm={{ label: 'Leave', destructive: true, onClick: leave }}
          onCancel={() => setLeaving(false)}
        />
      ) : null}
    </>
  );
}
