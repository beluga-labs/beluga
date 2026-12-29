import { LEVELS, LEVEL_IS, levelOf } from '@beluga/core/sentinel/leash.js';
import type { Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { IconButton } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './inside.module.css';

/** How far it goes, as one choice. A mix that fits none is Custom, and stays as it is until you pick. */
export function MayDo({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const a = useSentinelActions();
  const alone = useApp((st) => st.sentinel.pod?.alone[item.id]);
  const level = levelOf(item);
  return (
    <section className={s.block} aria-label="What I may do">
      <h3 className={s.title}>What I may do</h3>
      <div className={s.pills} role="radiogroup" aria-label="What I may do">
        {LEVELS.map((l) => (
          <button key={l} type="button" role="radio" aria-checked={l === level} className={s.pill} data-on={l === level ? '' : undefined} onClick={() => l !== level && save({ access: LEVEL_IS[l].access, bot: { initiative: LEVEL_IS[l].initiative } })}>
            {LEVEL_IS[l].label}
          </button>
        ))}
        {level ? null : (
          <span className={s.pill} data-on="" data-fixed="">
            Custom
          </span>
        )}
      </div>
      <p className={s.also}>{level ? LEVEL_IS[level].says : 'Set by hand, under Settings. Picking one of these replaces that.'}</p>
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
