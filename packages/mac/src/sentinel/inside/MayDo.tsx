import { botOf } from '@beluga/core/sentinel/bot.js';
import { LEVELS, LEVEL_IS, type Level, levelOf } from '@beluga/core/sentinel/leash.js';
import type { Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { IconButton } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { useSentinelActions } from '../use-sentinel.js';
import { Creature } from '../bot/Creature.js';
import s from './inside.module.css';
import r from './road.module.css';

const ICON: Readonly<Record<Level, IconName>> = { watch: 'eye', suggest: 'bulb', prepare: 'pencil', handle: 'check' };

/** How far it goes, as one choice. A mix that fits none is Custom, and stays as it is until you pick. */
export function MayDo({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const a = useSentinelActions();
  const alone = useApp((st) => st.sentinel.pod?.alone[item.id]);
  const level = levelOf(item);
  return (
    <section className={s.block} aria-label="What I may do">
      <h3 className={s.title}>What I may do</h3>
      <div className={r.road} data-at={level ?? 'custom'} role="radiogroup" aria-label="What I may do">
        {level ? (
          <span className={r.it} aria-hidden="true">
            <Creature bot={botOf(item)} mood={item.paused ? 'asleep' : 'idle'} size={62} still />
          </span>
        ) : null}
        {LEVELS.map((l, i) => (
          <button key={l} type="button" role="radio" aria-checked={l === level} className={r.stop} data-mine={(level !== undefined && i <= LEVELS.indexOf(level)) || undefined} title={LEVEL_IS[l].says} onClick={() => l !== level && save({ access: LEVEL_IS[l].access, bot: { initiative: LEVEL_IS[l].initiative } })}>
            <i>
              <Icon name={ICON[l]} size={16} />
            </i>
            {LEVEL_IS[l].label}
          </button>
        ))}
      </div>
      <p className={s.also}>{level ? LEVEL_IS[level].says : 'Custom: set by hand, in My Job and You and Me. Picking one of these replaces that.'}</p>
      {alone?.length ? (
        <>
          <p className={s.also}>Without asking, because you said so:</p>
          <ul className={s.knows}>
            {alone.map((sort) => (
              <li key={sort}>
                <span>{sort.replace(/-/g, ' ')}</span>
                <IconButton size="small" icon="x" label={`Ask me again before “${sort.replace(/-/g, ' ')}”`} onClick={() => void a.act(() => a.api.endAlone(item.id, sort, false), 'It asks you again')} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
