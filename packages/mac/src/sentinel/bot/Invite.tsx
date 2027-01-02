import { useEffect, useRef, useState } from 'react';
import { dndActive } from '@beluga/shared/quiet.js';
import { IconButton } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { useWindowActive } from '../../lib/window-active.js';
import { useSentinelActions } from '../use-sentinel.js';
import { Cta, Ctas } from './Ctas.js';
import { Pond } from './Leap.js';
import { roll } from './LookPicker.js';
import { OUT_MS } from './pond-shape.js';
import { amongThem } from './visits.js';
import s from './visitor.module.css';

const COMES_MS = 6_000;
const STAYS_MS = 25_000;

/**
 * The one invitation, for somebody who never had a whale (docs/sentinel-bots.md, Offers). It is
 * written down before it shows, so it comes once ever: tapped, waved off or not looked at.
 */
export function Invite() {
  const a = useSentinelActions();
  const may = useApp((st) => st.sentinel.pod?.invite === true);
  const quiet = useApp((st) => dndActive(st.prefs.notify) || Boolean(st.network.self && (st.network.self.appearOffline || st.network.self.presence.state === 'dnd')));
  const there = useApp((st) => amongThem(st.view));
  const here = useWindowActive();
  const [bot] = useState(() => roll([]));
  const [is, setIs] = useState<'no' | 'here' | 'leaving'>('no');
  const [held, setHeld] = useState(false);
  const asked = useRef(false);
  useEffect(() => {
    if (!may || quiet || there || !here || asked.current) return;
    const t = setTimeout(() => {
      asked.current = true;
      void a.api.podInvited().then((yes) => yes && setIs('here'), () => undefined);
    }, COMES_MS);
    return () => clearTimeout(t);
  }, [may, quiet, there, here]);
  useEffect(() => {
    if (is === 'no' || (is === 'here' && (held || !here))) return;
    const t = setTimeout(() => setIs(is === 'here' ? 'leaving' : 'no'), is === 'here' ? STAYS_MS : OUT_MS);
    return () => clearTimeout(t);
  }, [is, held, here]);
  if (is === 'no') return null;
  const bye = (): void => setIs('leaving');
  const show = (): void => (bye(), a.openList());
  return (
    <aside data-visitor="" className={s.visitor} data-leaving={is === 'leaving' || undefined} data-testid="pod-invite" aria-label={`${bot.name} came by`} onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}>
      <div className={s.says} role="status">
        <header className={s.head}>
          <strong>{bot.name}</strong>
          <span>from your pod</span>
          <IconButton size="small" icon="x" label={`Bye, ${bot.name}`} onClick={bye} />
        </header>
        <p className={s.words}>Want to see what your pod could do for you?</p>
        <Ctas label="Your pod">
          <Cta main onTap={show}>
            Show Me
          </Cta>
          <Cta onTap={bye}>No, Thanks</Cta>
        </Ctas>
      </div>
      <button type="button" className={s.body} aria-label="Show me my pod" onClick={show}>
        <Pond bot={bot} mood="happy" leaving={is === 'leaving'} />
      </button>
    </aside>
  );
}
