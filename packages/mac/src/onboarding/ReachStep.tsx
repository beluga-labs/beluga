import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { Switch } from '../dialogs/settings-controls.js';
import { previewRequestPopup } from '../gateway/request-native.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { notificationSettings } from '../lib/os-words.js';
import { askNotificationPermission, openNotificationSettings, useNotificationAccess } from '../lib/sounds/access.js';
import { sameDeep } from '../lib/stable.js';
import { useClock } from '../lib/window-active.js';
import { errorText, quietly } from '../network/use-net.js';
import { Pairing } from '../phone/Phone.js';
import { Rise, Words } from './fx.js';
import { useGuide } from './guide.js';
import { Line } from './parts.js';
import s from './onboarding.module.css';

/** Your name, saved on Return, on leaving the field, and when the step goes (⌘] doesn't blur). */
function useName(): { readonly name: string; readonly type: (v: string) => void; readonly save: () => void } {
  const api = useApi();
  const self = useApp((st) => st.network.self?.name ?? st.self?.name ?? '');
  const [name, setName] = useState(self);
  const typed = useRef({ name, self });
  typed.current = { name, self };
  const save = (): void => {
    const next = typed.current.name.trim();
    if (next && next !== typed.current.self) void api.session.rename(next);
  };
  useEffect(() => save, []);
  return { name, type: setName, save };
}

/** The real pairing (Settings › Devices › Phone): a button in its line, the QR under it once it is open. */
function usePairing(): { readonly open: boolean; readonly phones: number; readonly busy: boolean; readonly error: string | undefined; readonly start: () => void } {
  const { client } = useBeluga();
  const open = useApp((st) => st.companion.pairing, sameDeep) !== undefined;
  const phones = useApp((st) => st.companion.devices.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const start = (): void => {
    setBusy(true);
    setError(undefined);
    quietly(client, client.api.companion['pair.start']())
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => setBusy(false));
  };
  return { open, phones, busy, error, start };
}

/**
 * How Beluga reaches you: what to call you, the card on your screen when something waits, the
 * system's notifications, and your phone. While a phone is being paired, only that shows.
 */
export function ReachStep() {
  const api = useApi();
  const notify = useApp((st) => st.prefs.notify);
  const { name, type, save } = useName();
  const { access, recheck } = useNotificationAccess();
  const [asked, setAsked] = useState(false);
  const pairing = usePairing();
  const now = useClock(pairing.open, 30_000);
  const popups = notify.popup !== false;
  const first = name.trim().split(/\s+/)[0];
  useGuide({ says: pairing.open ? 'Point your phone here!' : first ? `Hi, ${first}!` : 'What’s your name?', cheer: `${popups}-${access?.state === 'allowed'}-${pairing.phones}` });
  const ask = (): void => {
    setAsked(true);
    void askNotificationPermission()
      .then(recheck)
      .catch(() => undefined);
  };
  return (
    <div className={s.narrow}>
      <h2 className={s.title}>
        <Words text="How do I reach you?" />
      </h2>
      <Rise delay={0.15} className={s.body}>
        Sometimes an agent has a question, or a task is ready. This is how you find out.
      </Rise>
      <Rise delay={0.25} className={s.card}>
        {pairing.open ? (
          <div className={s.pairing}>
            <Pairing now={now} />
          </div>
        ) : (
          <>
            <Line label="Your name" detail="Friends see it when you work together.">
              <input className={s.input} aria-label="Your name" value={name} placeholder="Your name" maxLength={64} onChange={(e) => type(e.target.value)} onBlur={save} />
            </Line>
            <Line label="A card on your screen" detail="Over any app. It never takes your keyboard.">
              <button type="button" className={s.quiet} onClick={previewRequestPopup}>
                Show Me
              </button>
              <Switch label="Show a card on my screen when something needs me" on={popups} onChange={(v) => void api.session.setPrefs({ notify: { ...notify, popup: v } })} />
            </Line>
            <Line label="Notifications" detail={access?.state === 'off' ? `Turned off in ${notificationSettings()}.` : 'So you can also find it later.'}>
              {access?.state === 'allowed' ? (
                <span className={s.done}>
                  <Icon name="check" size={12} /> Allowed
                </span>
              ) : access?.state === 'off' ? (
                <button type="button" className={s.quiet} onClick={() => void openNotificationSettings()}>
                  Open Settings
                </button>
              ) : (
                <button type="button" className={s.quiet} disabled={asked} onClick={ask}>
                  {asked ? 'Asked' : 'Allow'}
                </button>
              )}
            </Line>
            <Line label="Your phone" detail={pairing.error ?? 'Answer your agents from anywhere. Android only for now.'}>
              {pairing.phones ? (
                <span className={s.done}>
                  <Icon name="check" size={12} /> Paired
                </span>
              ) : (
                <button type="button" className={s.quiet} disabled={pairing.busy} onClick={pairing.start}>
                  {pairing.busy ? 'Opening…' : 'Pair…'}
                </button>
              )}
            </Line>
          </>
        )}
      </Rise>
    </div>
  );
}
