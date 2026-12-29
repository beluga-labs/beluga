import type { Offer } from '@beluga/core/sentinel/offers.js';
import { agoWords } from '@beluga/core/sentinel/last-heard.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { openSettings } from '../../lib/native-routes.js';
import { useClock } from '../../lib/window-active.js';
import { Cta, Ctas } from '../bot/Ctas.js';
import { useMakeOne } from '../bot/make-one.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './offers.module.css';

/**
 * Whales the pod offers because of what you really do (docs/sentinel-bots.md, Offers). They are here
 * when you come, and nowhere else: nothing tells you about them.
 */
export function PodOffers() {
  const offers = useApp((st) => st.sentinel.pod?.offers);
  const look = useApp((st) => st.sentinel.pod?.look);
  const now = useClock(true, 60_000);
  const { ui } = useBeluga();
  if (!offers?.length) return null;
  return (
    <section className={s.offers} aria-label="Whales for you">
      <header>
        <h2>For you, from what you do</h2>
      </header>
      <ul>
        {offers.map((o, i) => (
          <One key={o.id} o={o} main={i === 0} />
        ))}
      </ul>
      <p className={s.from}>
        {look
          ? `${look.with} looked at ${look.projects} ${look.projects === 1 ? 'project' : 'projects'} and what you asked lately, ${agoWords(look.at, now)}: one question of about ${look.words.toLocaleString()} words, from what was left of your week.`
          : 'Counted on this computer, from what you asked lately. No agent was used.'}{' '}
        <button type="button" onClick={() => openSettings(ui, 'claude', 'pod-looks')}>
          Settings
        </button>
      </p>
    </section>
  );
}

function One({ o, main }: { o: Offer; main: boolean }) {
  const a = useSentinelActions();
  const make = useMakeOne();
  const yes = (): void => {
    void make({ words: o.say }).then((made) => made && void a.act(() => a.api.offerAnswer(o.id, true)));
  };
  return (
    <li>
      <div>
        <strong>{o.title}</strong>
        <p>{o.because}</p>
        {o.sample?.length ? (
          <ul className={s.sample} aria-label="What it would show now">
            {o.sample.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        ) : null}
      </div>
      <Ctas label={o.title} slim>
        <Cta main={main} title={`“${o.say}”`} onTap={yes}>
          Make This Whale
        </Cta>
        <Cta onTap={() => void a.act(() => a.api.offerAnswer(o.id, false))}>Not Now</Cta>
      </Ctas>
    </li>
  );
}
