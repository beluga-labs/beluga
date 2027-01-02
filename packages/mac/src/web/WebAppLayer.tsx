import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState } from 'react';
import { APP_ONLY, APP_URL, INSTALL_CHANGED, INSTALL_SIGNS, INSTALL_STEPS, INSTALL_TITLE, INSTALL_WHY, type InstallStep, MOVES_TITLE, MOVES_WHY, NOTIFY_TITLE, NOTIFY_WHY, webApp } from '@beluga/shared/web-app.js';
import { Button, IconButton } from '../components/ui.js';
import { toast, useApp, useBeluga } from '../lib/beluga.js';
import { usePhoneLayout } from '../lib/phone-layout.js';
import { waitingList } from '../layout/waiting-model.js';
import s from './web-app.module.css';

/**
 * Beluga installed from a phone's browser (docs/web.md, Installing it): a small card offers it once, on a second visit
 * and only on Overview, where it covers nothing you're doing; the sheet says how this phone does it. Once installed, the
 * same card offers notifications. Both are always in Settings › Advanced › Web access. Nothing in the desktop app.
 */

/** Overview has been still for this long before anything is offered. */
const CALM_MS = 6_000;
/** The icon's number follows this long behind. */
const BADGE_MS = 2_000;
const OPEN = 'beluga:add-to-home';
export const openInstall = (): void => void document.dispatchEvent(new Event(OPEN));

export function WebAppLayer() {
  return webApp() ? <Layer app={webApp()!} /> : null;
}

function Layer({ app }: { app: NonNullable<ReturnType<typeof webApp>> }) {
  const { client } = useBeluga();
  const phone = usePhoneLayout();
  const calm = useApp((st) => st.view.kind === 'overview');
  const [offer, setOffer] = useState<'install' | 'notify'>();
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (!phone || !calm || offer) return;
    // Not over a whale that came by with something (sentinel/bot/Visitor.tsx): once it has gone.
    const timer = setInterval(() => void (document.querySelector('[data-visitor]') ? undefined : app.suggest().then(setOffer, () => undefined)), CALM_MS);
    return () => clearInterval(timer);
  }, [app, phone, calm, offer]);
  useEffect(() => {
    const open = (): void => setSheet(true);
    document.addEventListener(OPEN, open);
    return () => document.removeEventListener(OPEN, open);
  }, []);
  // How many things need you, on the icon.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const count = (): void => {
      timer = undefined;
      app.badge(waitingList(client.store.getState()).length);
    };
    const later = (): void => void (timer ??= setTimeout(count, BADGE_MS));
    later();
    const off = client.store.subscribe(later);
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [app, client]);

  // One thing at a time: a whale that comes by meanwhile waits for this to go (visitor.module.css).
  const shown = calm && offer !== undefined && !sheet;
  useEffect(() => {
    document.documentElement.toggleAttribute('data-offer', shown);
    return () => document.documentElement.removeAttribute('data-offer');
  }, [shown]);

  const done = (): void => {
    if (offer) app.offered(offer);
    setOffer(undefined);
  };
  const notify = (): void => {
    done();
    void app.pushOn().then(
      (state) => (state === 'on' ? toast(client, 'Notifications are on.', 'success') : undefined),
      (err: unknown) => toast(client, err instanceof Error ? err.message : 'Notifications didn’t turn on.', 'error'),
    );
  };
  return (
    <>
      <div className={s.card} data-shown={shown || undefined} inert={!shown} role="region" aria-label={offer === 'notify' ? NOTIFY_TITLE : INSTALL_TITLE}>
        <img src="/icons/icon-192.png" alt="" width={40} height={40} />
        <div className={s.cardText}>
          <strong>{offer === 'notify' ? NOTIFY_TITLE : INSTALL_TITLE}</strong>
          <span>{offer === 'notify' ? NOTIFY_WHY : 'It opens like an app, at once.'}</span>
        </div>
        {offer === 'notify' ? (
          <Button variant="primary" onClick={notify}>
            Turn On
          </Button>
        ) : (
          <Button variant="primary" onClick={() => (done(), setSheet(true))}>
            Add
          </Button>
        )}
        <IconButton size="small" icon="x" label="Not now" onClick={done} />
      </div>
      {sheet ? <InstallSheet onClose={() => setSheet(false)} /> : null}
    </>
  );
}

/** How this phone adds Beluga to its Home Screen. */
function InstallSheet({ onClose }: { onClose: () => void }) {
  const app = webApp()!;
  const [anyway, setAnyway] = useState(!app.moves);
  const [way, setWay] = useState(app.way());
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    app.offered('install');
    const look = (): void => setWay(app.way());
    document.addEventListener(INSTALL_CHANGED, look);
    return () => document.removeEventListener(INSTALL_CHANGED, look);
  }, [app]);
  const install = (): void => void app.install().then((yes) => (yes ? onClose() : undefined));
  return (
    <Dialog.Root open onOpenChange={(v) => (v ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content ref={box} className={s.sheet} aria-describedby={undefined} onOpenAutoFocus={(e) => (e.preventDefault(), box.current?.focus())}>
          <img className={s.icon} src="/icons/icon-192.png" alt="" width={64} height={64} />
          <Dialog.Title className={s.title}>{anyway ? INSTALL_TITLE : MOVES_TITLE}</Dialog.Title>
          <p className={s.why}>{anyway ? INSTALL_WHY : MOVES_WHY}</p>
          {anyway && way !== 'prompt' ? (
            <ol className={s.steps}>
              {INSTALL_STEPS[way].map((step) => (
                <li key={step.sign}>
                  <Sign sign={step.sign} />
                  <span>{step.text}</span>
                </li>
              ))}
            </ol>
          ) : null}
          <div className={s.buttons}>
            {anyway && way === 'prompt' ? (
              <Button variant="primary" size="large" onClick={install}>
                Install
              </Button>
            ) : (
              <Button variant={anyway ? 'plain' : 'primary'} size="large" onClick={onClose}>
                Got It
              </Button>
            )}
            {anyway ? null : (
              <Button variant="quiet" size="large" onClick={() => setAnyway(true)}>
                Add Anyway
              </Button>
            )}
          </div>
          {anyway ? (
            <p className={s.only}>
              {APP_ONLY}{' '}
              <a href={APP_URL} target="_blank" rel="noreferrer">
                Get the app
              </a>
            </p>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Sign({ sign }: { sign: InstallStep['sign'] }) {
  return (
    <svg className={s.sign} width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sign === 'menu' ? 2.6 : 1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={INSTALL_SIGNS[sign]} />
    </svg>
  );
}
