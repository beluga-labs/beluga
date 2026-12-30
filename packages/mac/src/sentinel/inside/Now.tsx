import { useRef } from 'react';
import { silentOf, silentWords } from '@beluga/core/sentinel/last-heard.js';
import { type Sentinel, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { useClock } from '../../lib/window-active.js';
import { End } from '../ends/End.js';
import { useEnds } from '../ends/use-ends.js';
import { useSentinelState } from '../use-sentinel.js';
import { Swim } from './Swim.js';
import s from './inside.module.css';

/** How things stand: it on its way between two looks, and what it has open. */
export function Now({ item }: { item: Sentinel }) {
  const state = useSentinelState();
  const now = useClock(true, 60_000);
  const open = useEnds(item.id);
  const silent = silentOf(state, item, now);
  const list = useRef<HTMLUListElement>(null);
  return (
    <section className={s.block} aria-label="Now">
      <Swim item={item} open={open} silent={silent} now={now} onEnd={(id) => list.current?.querySelector(`[data-end="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })} />
      <p className={s.when} data-tone={silent ? 'error' : undefined}>
        {silent ? silentWords(silent, now) : `${scheduleSentence(item.trigger, (id) => state.items.find((x) => x.id === id)?.name)}${open.length ? '' : '. Nothing is open: what I find stays here until it is settled'}`}
      </p>
      {open.length ? (
        <ul ref={list} className={s.open}>
          {open.map((e, i) => (
            <End key={e.id} e={e} item={item} own lead={i === 0} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
