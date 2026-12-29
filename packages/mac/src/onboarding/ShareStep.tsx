import { useState } from 'react';
import type { TelemetryLevel } from '@beluga/core/telemetry-store.js';
import { PrivacyNoticeLink, TelemetryLevels } from '../components/TelemetryLevels.js';
import { useApi, useApp } from '../lib/beluga.js';
import { TELEMETRY_FOOT, TELEMETRY_TITLE } from '../lib/telemetry.js';
import { Rise, Words } from './fx.js';
import { useGuide } from './guide.js';
import s from './onboarding.module.css';

/** The guide takes every answer well, Off too: it never nudges. */
const SAYS: Readonly<Record<TelemetryLevel | 'none', string>> = { none: 'It’s up to you.', off: 'Not a word, then.', limited: 'Thank you!', on: 'Thank you!' };

/**
 * Usage statistics (BLG-922): Off, Essential or On, with nothing picked. Only a click
 * on Essential or On shares; Continue or Skip with nothing picked is Off (levelOnLeave, when the
 * onboarding closes). Only builds that can send show this step (onboarding-model.ts).
 */
export function ShareStep({ onPick }: { readonly onPick?: () => void }) {
  const api = useApi();
  const level = useApp((st) => st.telemetry.level);
  // Yours at once (the daemon's copy follows a moment later).
  const [picked, setPicked] = useState<TelemetryLevel | undefined>(level);
  useGuide({ says: SAYS[picked ?? 'none'], cheer: picked ?? 'none' });
  const pick = (l: TelemetryLevel): void => {
    setPicked(l);
    onPick?.();
    void api.telemetry.choose(l, 'onboarding').catch(() => undefined);
  };
  return (
    <div className={s.narrow}>
      <h2 className={s.title}>
        <Words text={`${TELEMETRY_TITLE}.`} />
      </h2>
      <Rise delay={0.15} className={s.body}>
        Beluga is free and open source. Usage statistics show us what to improve. Nothing is sent unless you choose it.
      </Rise>
      <Rise delay={0.25} className={s.levels}>
        <TelemetryLevels value={picked} onChange={pick} name="telemetry-onboarding" />
      </Rise>
      <Rise delay={0.4} className={s.foot}>
        {TELEMETRY_FOOT} <PrivacyNoticeLink />
      </Rise>
    </div>
  );
}
