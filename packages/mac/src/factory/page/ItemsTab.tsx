import { useState } from 'react';
import type { FactoryItem, FactoryView } from '@beluga/shared/factory.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Avatar, Button, Dot } from '../../components/ui.js';
import { Select } from '../../dialogs/settings-controls.js';
import { type WhoFilter, accessShown, itemsFor } from './page-model.js';
import { nameIn, useFactoryCall } from './use-factory-call.js';
import { useOpenItem } from './open.js';
import p from './page.module.css';

/**
 * Chats, Plans or Sentinels on a factory (BLG-1528): every member's, each with its owner and its state
 * (Open, Claimed; Private only on your own). Filter by Everyone, Mine or one person.
 */

const KIND_ICON: Readonly<Record<FactoryItem['item']['kind'], IconName>> = { chat: 'chat', worktree: 'branch', plan: 'graph', sentinel: 'sentinel', task: 'task' };
const NONE: Readonly<Record<'chats' | 'plans' | 'sentinels', string>> = { chats: 'No chats here yet.', plans: 'No plans here yet.', sentinels: 'No sentinels here yet.' };

const whoValue = (who: WhoFilter): string => (typeof who === 'string' ? who : who.person);
const whoOf = (value: string): WhoFilter => (value === 'mine' || value === 'everyone' ? value : { person: value });

export function ItemsTab({ factory, tab, you }: { readonly factory: FactoryView; readonly tab: 'chats' | 'plans' | 'sentinels'; readonly you: string | undefined }) {
  const [who, setWho] = useState<WhoFilter>('everyone');
  const items = itemsFor(factory, tab, who, you);
  const people = factory.members.filter((m) => m.peerId !== you);
  return (
    <div className={p.stack}>
      <div className={p.bar}>
        <span className={p.grow} />
        <Select
          label="Whose"
          value={whoValue(who)}
          onChange={(v) => setWho(whoOf(v))}
          options={[{ value: 'everyone', label: 'Everyone' }, { value: 'mine', label: 'Mine' }, ...people.map((m) => ({ value: m.peerId, label: m.name }))]}
        />
      </div>
      <div className={p.list} role="list" aria-label={tab}>
        {items.length ? items.map((it) => <ItemRow key={`${it.item.kind}:${it.item.id}`} factory={factory} item={it} you={you} />) : <div className={p.empty}>{NONE[tab]}</div>}
      </div>
    </div>
  );
}

function ItemRow({ factory, item, you }: { readonly factory: FactoryView; readonly item: FactoryItem; readonly you: string | undefined }) {
  const call = useFactoryCall();
  const open = useOpenItem(factory);
  const mine = item.owned.owner === you;
  const owner = mine ? 'You' : nameIn(factory, item.owned.owner);
  const state = accessShown(item.owned.access, mine);
  return (
    <div role="listitem" data-factory-item={item.item.id}>
      <div className={p.row}>
        <Avatar name={nameIn(factory, item.owned.owner)} id={item.owned.owner} size={24} />
        <span className={p.rowText}>
          <span className={p.rowTitle}>
            <Icon name={KIND_ICON[item.item.kind]} size={12} />{' '}
            {open && (item.item.kind === 'chat' || item.item.kind === 'worktree') ? (
              <button type="button" className={p.link} onClick={() => open(item.item.id)}>
                {item.title}
              </button>
            ) : (
              item.title
            )}
          </span>
          <span className={p.dim}>
            {owner}
            {item.project ? ` · ${item.project}` : ''}
          </span>
        </span>
        {item.running ? <Dot tone={item.item.kind === 'worktree' ? 'worktree' : item.item.kind === 'plan' ? 'plan' : 'claude'} live /> : null}
        {state ? <span className={p.badge}>{state}</span> : null}
        {item.item.kind === 'sentinel' && !mine ? (
          <Button size="small" onClick={() => void call('factory.follow', [factory.id, item.item.id], `You follow ${item.title} now: its reports reach you.`)}>
            Follow
          </Button>
        ) : null}
      </div>
      {item.tasks?.length ? (
        <div className={p.tasks}>
          {item.tasks.map((t) => (
            <div key={t.key} className={p.task}>
              <span className={p.dim}>{t.key}</span>
              <span className={p.grow}>{t.title}</span>
              {t.claimedBy ? (
                <span className={p.dim}>{t.claimedBy === you ? 'Yours' : nameIn(factory, t.claimedBy)}</span>
              ) : (
                <Button size="small" onClick={() => void call('factory.task.doHere', [factory.id, t.key], `${t.key} runs on ${factory.name}.`)}>
                  Do It There
                </Button>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
