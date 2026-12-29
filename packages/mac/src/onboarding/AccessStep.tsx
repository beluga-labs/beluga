import { useState } from 'react';
import { Icon } from '../components/Icon.js';
import { MAC_PERMISSIONS } from '../dialogs/mac-permissions-copy.js';
import { type PrivacyPane, requestPrivacy, usePrivacyAccess } from '../lib/privacy.js';
import { Rise, Words } from './fx.js';
import { useGuide } from './guide.js';
import { Line } from './parts.js';
import s from './onboarding.module.css';

/** The four macOS permissions on one card, each optional and off until you allow it (Settings › Agent › On this Mac has them later). */
export function AccessStep() {
  const { access, recheck } = usePrivacyAccess();
  const [failed, setFailed] = useState<{ readonly pane: PrivacyPane; readonly why: string }>();
  const allowed = MAC_PERMISSIONS.filter((p) => access?.[p.pane] === 'granted').length;
  useGuide({ says: allowed === MAC_PERMISSIONS.length ? 'All fins on deck!' : allowed ? 'Thank you!' : 'Only if you like.', cheer: allowed });
  const open = (pane: PrivacyPane): void => {
    setFailed(undefined);
    requestPrivacy(pane).then(recheck, (err: unknown) => setFailed({ pane, why: err instanceof Error ? err.message : String(err) }));
  };
  return (
    <div className={s.narrow}>
      <h2 className={s.title}>
        <Words text="What may your agent use?" />
      </h2>
      <Rise delay={0.15} className={s.body}>
        All of these are optional. Your agent codes just as well without them.
      </Rise>
      <Rise delay={0.25} className={s.card}>
        {MAC_PERMISSIONS.map((p) => (
          <Line key={p.pane} label={p.name} detail={failed?.pane === p.pane ? failed.why : p.why} icon={<Icon name={p.icon} size={17} className={s.lineIcon} />}>
            {access?.[p.pane] === 'granted' ? (
              <span className={s.done}>
                <Icon name="check" size={12} /> Allowed
              </span>
            ) : (
              <button type="button" className={s.quiet} aria-label={`Allow ${p.name}`} onClick={() => open(p.pane)}>
                Allow…
              </button>
            )}
          </Line>
        ))}
      </Rise>
      <Rise delay={0.4} className={s.foot}>
        You find them later in Settings › Agent.
      </Rise>
    </div>
  );
}
