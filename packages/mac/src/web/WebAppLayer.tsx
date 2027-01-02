import * as Dialog from '@radix-ui/react-dialog';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { ADDED_TITLE, ADDED_WHY, APP_ONLY, APP_URL, CONNECT_LINE, INSTALL_CHANGED, installShows, INSTALL_SIGNS, INSTALL_STEPS, INSTALL_TITLE, INSTALL_WHY, type InstallStep, MOVES_TITLE, MOVES_WHY, NOTIFY_TITLE, NOTIFY_WHY, webApp } from '@beluga/shared/web-app.js';
import { Icon } from '../components/Icon.js';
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
  const [sheet, setSheet] = useState(app.connecting);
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
      {sheet ? <InstallSheet connecting={app.connecting} onClose={() => setSheet(false)} /> : null}
    </>
  );
}

/** How this phone adds Beluga to its Home Screen. */
function InstallSheet({ connecting, onClose }: { connecting: boolean; onClose: () => void }) {
  const app = webApp()!;
  // The icon was made (Android says so), or was opened: the computer hears that from an iPhone's new app.
  const opened = useApp((st) => st.webConnect?.phone?.home === true);
  const [installed, setInstalled] = useState(false);
  const added = installed || (connecting && opened);
  const [anyway, setAnyway] = useState(!app.moves);
  const [way, setWay] = useState(app.way());
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    app.offered('install');
    installShows();
    const look = (): void => setWay(app.way());
    const done = (): void => setInstalled(true);
    document.addEventListener(INSTALL_CHANGED, look);
    addEventListener('appinstalled', done);
    return () => {
      document.removeEventListener(INSTALL_CHANGED, look);
      removeEventListener('appinstalled', done);
    };
  }, [app]);
  const install = (): void => void app.install().then((yes) => (yes ? (connecting ? setInstalled(true) : onClose()) : undefined));
  if (added)
    return (
      <Shell box={box} onClose={onClose}>
        {connecting ? <ConnectLine at={3} /> : null}
        <img className={s.icon} src="/icons/icon-192.png" alt="" width={64} height={64} />
        <Dialog.Title className={s.title}>{ADDED_TITLE}</Dialog.Title>
        <p className={s.why}>{ADDED_WHY}</p>
        <div className={s.buttons}>
          <Button variant="primary" size="large" onClick={onClose}>
            Got It
          </Button>
        </div>
      </Shell>
    );
  return (
    <Shell box={box} onClose={onClose}>
      {connecting ? <ConnectLine at={2} /> : null}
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
      {anyway && !connecting ? (
        <p className={s.only}>
          {APP_ONLY}{' '}
          <a href={APP_URL} target="_blank" rel="noreferrer">
            Get the app
          </a>
        </p>
      ) : null}
    </Shell>
  );
}

function Shell({ box, onClose, children }: { box: RefObject<HTMLDivElement | null>; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog.Root open onOpenChange={(v) => (v ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content ref={box} className={s.sheet} aria-describedby={undefined} onOpenAutoFocus={(e) => (e.preventDefault(), box.current?.focus())}>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Where you are in connecting this phone; the door's pages began it. */
function ConnectLine({ at }: { at: number }) {
  return (
    <ol className={s.line} aria-label="Connecting this phone">
      {CONNECT_LINE.map((text, i) => (
        <li key={text} data-was={i < at || undefined} {...(i === at ? { 'aria-current': 'step' as const } : {})}>
          <i>{i < at ? <Icon name="check" size={10} /> : i + 1}</i>
          {text}
        </li>
      ))}
    </ol>
  );
}

function Sign({ sign }: { sign: InstallStep['sign'] }) {
  return (
    <svg className={s.sign} width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sign === 'menu' ? 2.6 : 1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={INSTALL_SIGNS[sign]} />
    </svg>
  );
}
