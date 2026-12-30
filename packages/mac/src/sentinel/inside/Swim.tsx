import type { LooseEnd } from '@beluga/core/sentinel/ends.js';
import { type Silent, agoWords } from '@beluga/core/sentinel/last-heard.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { type Sentinel, lastRunOf } from '@beluga/core/sentinel/model.js';
import { cx } from '../../components/ui.js';
import { Creature } from '../bot/Creature.js';
import { useMood } from '../bot/use-mood.js';
import { Water } from '../bot/Water.js';
import { nextText } from '../sentinel-model.js';
import { useSentinelState } from '../use-sentinel.js';
import s from './swim.module.css';

const TOWED = 4;

/**
 * How it stands, as you would see it: it swims from its last look to its next, as far along as the
 * time is, with each loose end on a line behind it. Asleep it lies at the start; out of reach it is
 * far off in the mist.
 */
export function Swim({ item, open, silent, now, onEnd }: { item: Sentinel; open: readonly LooseEnd[]; silent: Silent | undefined; now: number; onEnd: (id: string) => void }) {
  const state = useSentinelState();
  const mood = useMood(item);
  const last = lastRunOf(state, item.id);
  const from = last ? (last.endedAt ?? last.startedAt) : undefined;
  const next = item.paused || silent ? undefined : state.nextAt[item.id];
  const along = item.paused ? 0 : next === undefined ? 0.5 : from === undefined ? 0 : Math.min(1, Math.max(0, (now - from) / Math.max(1, next - from)));
  const towed = silent ? [] : open.slice(0, TOWED);
  return (
    <div className={cx(s.sea, silent && s.far)} style={{ '--along': along, '--towed': towed.length } as React.CSSProperties}>
      <div className={s.it}>
        {towed.length ? (
          <span className={s.tow}>
            {[...towed].reverse().map((e) => (
              <button key={e.id} type="button" className={s.crate} data-urgent={e.urgency === 'now' || undefined} data-state={e.state} title={e.title} aria-label={`Show “${e.title}”`} onClick={() => onEnd(e.id)} />
            ))}
          </span>
        ) : null}
        <Creature bot={botOf(item)} mood={silent ? 'idle' : mood} size={104} still={Boolean(silent)} />
      </div>
      <Water />
      <span className={s.ends}>
        <span>{from === undefined ? 'Not looked yet' : `Looked ${agoWords(from, now)}`}</span>
        <span>{item.paused ? 'Asleep' : silent ? 'Out of reach' : next !== undefined ? `Next ${nextText(next, now)}` : 'Waits for something to happen'}</span>
      </span>
    </div>
  );
}
