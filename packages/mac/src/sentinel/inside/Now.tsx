import { agoWords, silentOf, silentWords } from '@beluga/core/sentinel/last-heard.js';
import { type Sentinel, lastRunOf, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { useClock } from '../../lib/window-active.js';
import { End } from '../ends/End.js';
import { useEnds } from '../ends/use-ends.js';
import { nextText } from '../sentinel-model.js';
import { useSentinelState } from '../use-sentinel.js';
import s from './inside.module.css';

/** How things stand: when it looks, when it really looked last, and what it has open. */
export function Now({ item }: { item: Sentinel }) {
  const state = useSentinelState();
  const now = useClock(true, 60_000);
  const open = useEnds(item.id);
  const last = lastRunOf(state, item.id);
  const next = state.nextAt[item.id];
  const silent = silentOf(state, item, now);
  const looked = last ? `Looked ${agoWords(last.endedAt ?? last.startedAt, now)}` : 'Not looked yet';
  return (
    <section className={s.block} aria-label="Now">
      <h3 className={s.title}>Now</h3>
      <p className={s.sum} data-tone={silent ? 'error' : undefined}>
        {silent ? silentWords(silent, now) : `${scheduleSentence(item.trigger, (id) => state.items.find((x) => x.id === id)?.name)}. ${looked}${item.paused ? ', asleep now' : next !== undefined ? `, next ${nextText(next, now)}` : ''}.`}
      </p>
      {open.length ? (
        <ul className={s.open}>
          {open.map((e, i) => (
            <End key={e.id} e={e} item={item} own lead={i === 0} />
          ))}
        </ul>
      ) : (
        <p className={s.quiet}>Nothing is open. What I find stays here until it is settled.</p>
      )}
    </section>
  );
}
