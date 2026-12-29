import { useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { agoWords } from '@beluga/core/sentinel/last-heard.js';
import type { LooseEnd } from '@beluga/core/sentinel/ends.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown } from '../../components/SpecMenu.js';
import { IconButton } from '../../components/ui.js';
import { useDark } from '../../lib/use-dark.js';
import { useClock } from '../../lib/window-active.js';
import { CreatureFace, coatStyle } from '../bot/Creature.js';
import { Cta, Ctas } from '../bot/Ctas.js';
import { useSentinelActions } from '../use-sentinel.js';
import { useEndMenu } from './use-ends.js';
import s from './ends.module.css';

/** Its options, as buttons that say what they do. Point at one and it says how. */
function Options({ e, main }: { e: LooseEnd; /** Its first is the one main thing to do here. */ main: boolean }) {
  const a = useSentinelActions();
  const [sent, setSent] = useState(false);
  const tap = (label: string): void => {
    setSent(true);
    void a.act(() => a.api.endTap(e.id, label)).finally(() => setSent(false));
  };
  return (
    <Ctas label={e.title} slim>
      {e.options.map((o, i) => (
        <Cta key={o.label} main={main && i === 0} disabled={sent} title={o.plan} onTap={() => tap(o.label)}>
          {o.label}
        </Cta>
      ))}
    </Ctas>
  );
}

/** How it stands, when there is nothing to tap: worked on, settled, or watched. */
function Stands({ e, now }: { e: LooseEnd; now: number }) {
  if (e.state === 'closed') {
    return (
      <span className={s.stands} data-is="closed">
        <Icon name="check" size={12} />
        {e.outcome === 'ignored' ? 'Left alone' : e.outcome === 'done' ? 'You settled it' : (e.proof ?? 'Settled')}
      </span>
    );
  }
  if (e.state === 'working') {
    return (
      <span className={s.stands} data-is="working">
        <i aria-hidden="true" />
        {e.picked ? `${e.picked.label}: at it for ${agoWords(e.picked.at, now).replace(' ago', '')}` : 'At it'}
      </span>
    );
  }
  return <span className={s.stands}>I keep an eye on it</span>;
}

/**
 * One loose end. In a list it says whose it is and what it is; `bare`, under the words about it in a
 * whale's own chat, only what you can tap and how it stands.
 */
export function End({ e, item, bare, own, lead }: { e: LooseEnd; item: Sentinel; bare?: boolean; /** On its whale's own page: whose it is goes without saying. */ own?: boolean; /** The first of its group: said larger. */ lead?: boolean }) {
  const a = useSentinelActions();
  const menu = useEndMenu();
  const dark = useDark();
  const now = useClock(true, 60_000);
  const me = botOf(item);
  const act = (
    <>
      {e.state === 'waiting' ? <Options e={e} main={Boolean(bare || lead)} /> : <Stands e={e} now={now} />}
      <ActionsDropdown items={menu(e)}>
        <IconButton size="small" icon="more" label={`More for “${e.title}”`} />
      </ActionsDropdown>
    </>
  );
  if (bare) {
    return (
      <div className={s.bare} data-end={e.id} data-state={e.state} style={coatStyle(me.tint, dark)}>
        {act}
      </div>
    );
  }
  return (
    <li className={s.end} data-end={e.id} data-state={e.state} data-lead={(lead && !own) || undefined} data-own={own || undefined} style={coatStyle(me.tint, dark)}>
      {own ? null : <button type="button" className={s.whose} title={`Open ${me.name}`} aria-label={`Open ${me.name}`} onClick={() => a.open(item.id)}>
        <CreatureFace bot={me} mood={e.state === 'working' ? 'working' : 'idle'} size={34} />
      </button>}
      <div className={s.what} translate="no">
        <strong>{e.title}</strong>
        <p>{e.why}</p>
        <span className={s.from}>
          {[own ? undefined : me.name, e.project, agoWords(e.at, now)].filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className={s.act}>{act}</div>
    </li>
  );
}
