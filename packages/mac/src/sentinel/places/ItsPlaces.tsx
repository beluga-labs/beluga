import type { Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { stopped } from '@beluga/core/sentinel/needs.js';
import { Select } from '../../components/Select.js';
import { thisComputer, upFirst } from '../../lib/os-words.js';
import { Blocks } from './Blocks.js';
import { usePlaces } from './use-places.js';
import s from './places.module.css';

/**
 * One whale's own say on where it runs, under Where I live: as your list says, one place first, or one
 * place only. Below it, what keeps it from running at the others. Nothing for someone with one place.
 */
export function ItsPlaces({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const { view } = usePlaces();
  if (!view || view.places.length < 2 || item.from || item.friend || item.askedBy) return null;
  const { places } = view;
  const nameOf = (p: (typeof places)[number]): string => (p.kind === 'here' ? thisComputer() : p.name);
  const own = item.places;
  const value = !own ? 'list' : `${own.only ? 'only' : 'first'}:${own.ids[0]}`;
  const gone = own && !places.some((p) => p.id === own.ids[0]);
  const options = [
    { value: 'list', label: 'As my list says', description: `${places.map((p) => upFirst(nameOf(p))).join(', then ')}` },
    ...places.map((p) => ({ value: `first:${p.id}`, label: `${upFirst(nameOf(p))} first`, description: 'Then the others, in the order of your list' })),
    ...places.map((p) => ({ value: `only:${p.id}`, label: `Only ${nameOf(p)}`, description: 'It waits while that is off' })),
    ...(gone ? [{ value, label: 'A place that is gone', description: 'Pick another one' }] : []),
  ];
  const pick = (v: string): void => {
    const [how, id = ''] = v.split(':');
    if (how === 'list') return save({ places: null });
    save({ places: how === 'only' ? { ids: [id], only: true } : { ids: [id, ...places.map((p) => p.id).filter((x) => x !== id)] } });
  };
  const blocked = places.map((p) => ({ p, blocks: p.blocks.filter((b) => b.whale === item.id && b.kind !== 'only') })).filter(({ p, blocks }) => blocks.length && !p.idle);
  return (
    <div className={s.its} data-its-places={value}>
      <div className={s.itsRow}>
        <span>Runs on</span>
        <Select label="Where it runs" size="small" value={value} onChange={pick} options={options} />
      </div>
      {blocked.map(({ p, blocks }) => (
        <div key={p.id} className={s.itsPlace}>
          <strong>{stopped(blocks).size ? `Can’t run on ${nameOf(p)} yet` : `On ${nameOf(p)}`}</strong>
          <Blocks place={p} blocks={blocks} one={item} />
        </div>
      ))}
    </div>
  );
}
