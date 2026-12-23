import { useMemo, useState } from 'react';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { type FactoryView, isMineOn } from '@beluga/shared/factory.js';
import { Icon } from '../components/Icon.js';
import { type ActionItem } from '../components/SpecMenu.js';
import { Select } from '../components/Select.js';
import { Button } from '../components/ui.js';
import { useFactories } from '../factory/join/factories.js';
import { nameIn, useFactoryCall } from '../factory/page/use-factory-call.js';
import { useApp } from '../lib/beluga.js';
import { PersonAvatar } from '../network/Avatars.js';
import h from './home.module.css';
import s from './sentinel.module.css';

/** Where a sentinel runs and who sees it, when that's a factory (docs/factory.md, Sentinels). */

/** The factory a sentinel is on, while you're in it. */
export const useItsFactory = (item: Pick<Sentinel, 'from'> | undefined): FactoryView | undefined => useFactories().find((f) => f.id === item?.from?.factory);

/** Its place on a row and in its page's header: the factory's mark and name. Nothing for one that runs here. */
export function PlaceTag({ item }: { item: Pick<Sentinel, 'from'> }) {
  const factory = useItsFactory(item);
  if (!item.from) return null;
  const { name, mine, owner } = item.from;
  const off = !factory?.online;
  return (
    <span className={h.place} data-off={off || undefined} data-place={name} title={`${mine ? 'Yours' : `${owner}’s`}, runs on ${name}${off ? `. It can’t be reached now: this is what it last said` : ''}`}>
      <Icon name="factory" size={11} />
      {name}
      {mine ? null : ` · ${owner}`}
    </span>
  );
}

const SEES = {
  private: { label: 'Only me', description: 'Nobody else is told it exists, except this factory’s admins: they see its name and can pause it' },
  claimed: { label: 'My team', description: 'Members can follow it. They see its reports and numbers, never its prompts, commands, outputs or chats' },
} as const;

/** Only me, or the team: its owner's choice. */
export function WhoSees({ item }: { item: Sentinel }) {
  const call = useFactoryCall();
  const { from } = item;
  if (!from?.mine) return null;
  return (
    <Select<'private' | 'claimed'>
      label="Who sees it"
      size="small"
      value={from.access}
      options={(['private', 'claimed'] as const).map((v) => ({ value: v, ...SEES[v] }))}
      onChange={(v) => void call('factory.access.set', [from.factory, { kind: 'sentinel', id: item.id }, v], v === 'claimed' ? `Members of ${from.name} can follow “${item.name}” now` : `Only you see “${item.name}” now`)}
    />
  );
}

/** A sentinel's menu row for sharing it, or for no longer following a teammate's. */
export function useShareItem(): (item: Sentinel) => ActionItem[] {
  const call = useFactoryCall();
  return (item) => {
    const { from } = item;
    if (!from) return [];
    if (!from.mine) return [{ label: 'Stop Following', icon: 'eyeOff', hint: 'It and its numbers leave your page', separate: true, onSelect: () => void call('factory.unfollow', [from.factory, item.id], `You no longer follow “${item.name}”`) }];
    const next = from.access === 'private' ? 'claimed' : 'private';
    return [
      {
        label: from.access === 'private' ? 'Share with My Team' : 'Make It Only Mine',
        icon: from.access === 'private' ? 'people' : 'lock',
        hint: SEES[next].description,
        separate: true,
        onSelect: () => void call('factory.access.set', [from.factory, { kind: 'sentinel', id: item.id }, next], next === 'claimed' ? `Members of ${from.name} can follow “${item.name}” now` : `Only you see “${item.name}” now`),
      },
    ];
  };
}

/**
 * What teammates shared and you don't follow: one quiet line under your own list, folded. Following
 * one puts it with yours, and its numbers in reach of your boards; nothing of theirs shows before.
 */
export function SharedByTeam() {
  const factories = useFactories();
  const items = useApp((st) => st.sentinel.items);
  const call = useFactoryCall();
  const [open, setOpen] = useState(false);
  const shared = useMemo(
    () => factories.flatMap((f) => f.items.filter((it) => it.item.kind === 'sentinel' && it.owned.access === 'claimed' && !isMineOn(f, it.owned.owner) && !items.some((s) => s.id === it.item.id)).map((it) => ({ factory: f, item: it }))),
    [factories, items],
  );
  if (!shared.length) return null;
  return (
    <section aria-label="Shared by your team" className={h.shared}>
      <button type="button" className={h.sharedHead} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} />
        Shared by your team
        <span className={h.count}>{shared.length}</span>
      </button>
      {open ? (
        <ul className={h.sharedList}>
          {shared.map(({ factory, item }) => {
            const owner = nameIn(factory, item.owned.owner);
            return (
              <li key={item.item.id} className={h.sharedRow}>
                <PersonAvatar name={owner} id={item.owned.owner} size={18} />
                <span className={h.sharedName}>{item.title}</span>
                <span className={h.sharedOf}>{[owner, item.project, `on ${factory.name}`].filter(Boolean).join(' · ')}</span>
                <Button size="small" onClick={() => void call('factory.follow', [factory.id, item.item.id], `“${item.title}” is on your page now`)}>
                  Follow
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

/** On a teammate's page: whose it is, and what you get. */
export function FollowedBanner({ item }: { item: Sentinel }) {
  const call = useFactoryCall();
  const { from } = item;
  if (!from || from.mine) return null;
  return (
    <div className={s.banner} data-tone="info" role="status" data-testid="sentinel-followed">
      <PersonAvatar name={from.owner || 'A teammate'} id={from.owner} size={16} />
      <span className={s.bannerText}>
        {from.owner || 'A teammate'} shared this from {from.name}. You see its reports and numbers, and can put them on your boards. Only {from.owner || 'its owner'} changes or runs it.
      </span>
      <Button size="small" onClick={() => void call('factory.unfollow', [from.factory, item.id], `You no longer follow “${item.name}”`)}>
        Stop Following
      </Button>
    </div>
  );
}
