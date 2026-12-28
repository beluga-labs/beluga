import { useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import type { ChromeScreen, ChromeView } from '@beluga/shared/factory-chrome.js';
import type { FactoryView, SignInTarget } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Button, IconButton, cx } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { Row } from '../../dialogs/settings-controls.js';
import { useBeluga } from '../../lib/beluga.js';
import { thisComputer } from '../../lib/os-words.js';
import { LOOKS } from '../../machines/desktop/desktop-model.js';
import { RepairSheet } from './repair-sheet.js';
import { askChrome, useFactoryChrome } from './use-factory-chrome.js';
import { useFactoryCall } from './use-factory-call.js';
import s from './chrome.module.css';

/**
 * A Chrome of your own on a factory (docs/factory.md, Your Chrome there), and the factory's own: one row
 * that says how it is with the one thing to do, and a window onto its screen, which only its owner opens.
 */

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');

export function ChromeRow({ factory, target }: { readonly factory: FactoryView; readonly target: SignInTarget }) {
  const { chrome, older, act, look } = useFactoryChrome(factory);
  const call = useFactoryCall();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [installing, setInstalling] = useState<'going' | 'password'>();
  const [failed, setFailed] = useState<string>();
  const mine = target === 'mine';
  const admin = factory.you.role === 'admin';
  const view: ChromeView | undefined = chrome?.[target];
  const may = mine || admin;

  const install = (): void => {
    setFailed(undefined);
    setInstalling('going');
    void call('factory.setup.install', [factory.id, 'chrome']).then((v) => {
      const r = v as { readonly state?: string; readonly why?: string } | undefined;
      setInstalling(r?.state === 'needsAdmin' ? 'password' : undefined);
      if (r?.state === 'failed' || r?.state === 'noWay') setFailed(r.why);
      look();
    });
  };

  const detail = ((): string => {
    if (older) return 'Its Beluga is older than this. An admin updates it first.';
    if (!chrome || !view) return factory.online ? 'Looking…' : `${factory.name} doesn’t answer now.`;
    if (chrome.cant) return `${chrome.cant}.`;
    if (installing === 'going') return 'Installing Chrome there. This takes a minute or two.';
    if (failed) return failed;
    switch (view.state) {
      case 'missing':
        return admin ? `Not installed yet. ${factory.name} needs no screen for it: everyone then gets a Chrome of their own.` : chrome.asked ? 'Its admins know that you want it.' : 'An admin installs it first.';
      case 'new':
        return mine ? `Sign in to your sites once. Your work on ${factory.name} then uses them also while ${thisComputer()} is off.` : 'For its own whales. Sign it in with the factory’s own accounts.';
      case 'starting':
        return 'Starting…';
      case 'sign-in':
        return view.why ? `${view.why}.` : 'Not signed in to Claude yet.';
      case 'ready':
        return view.on ? 'Ready, and open now.' : 'Ready. It starts when your work needs it.';
      case 'failed':
        return `It didn’t start: ${view.why ?? 'try again'}.`;
    }
  })();

  const action = ((): { readonly label: string; readonly run: () => void } | undefined => {
    if (!chrome || !view || chrome.cant || !may || installing === 'going') return undefined;
    if (view.state === 'missing') return admin ? { label: 'Install…', run: install } : chrome.asked ? undefined : { label: 'Ask an Admin', run: () => void act('factory.chrome.ask', [], 'Its admins see that you want it') };
    if (view.state === 'starting') return undefined;
    return { label: view.state === 'new' ? 'Set Up…' : view.state === 'sign-in' ? 'Sign In…' : view.state === 'failed' ? 'Try Again' : 'Open…', run: () => setOpen(true) };
  })();
  const menu: ActionItem[] = [
    ...(view?.on ? [{ label: 'Stop It', icon: 'stop' as const, hint: 'It starts again when it is needed', onSelect: () => void act('factory.chrome.stop', [target]) }] : []),
    { label: 'Remove…', icon: 'x', danger: true, separate: true, onSelect: () => setRemoving(true) },
  ];
  const has = view && view.state !== 'missing' && view.state !== 'new';

  return (
    <div data-factory-chrome={target} data-state={view?.state}>
      <Row label="Chrome" detail={detail}>
        {action ? (
          <Button onClick={action.run} disabled={!factory.online}>
            {action.label}
          </Button>
        ) : null}
        {has && may ? (
          <ActionsDropdown items={menu}>
            <IconButton icon="more" label="More for Chrome" />
          </ActionsDropdown>
        ) : null}
      </Row>
      {open ? <ChromeWindow factory={factory} target={target} close={() => (setOpen(false), look())} /> : null}
      {installing === 'password' ? <RepairSheet factory={factory} what="chrome" close={() => (setInstalling(undefined), look())} /> : null}
      {removing ? (
        <Alert
          title={mine ? `Remove your Chrome from ${factory.name}?` : `Remove ${factory.name}’s own Chrome?`}
          message="Every sign-in in it is deleted there. Whales that use it wait until it is set up again."
          tone="danger"
          confirm={{ label: 'Remove', destructive: true, onClick: () => (setRemoving(false), void act('factory.chrome.remove', [target])) }}
          onCancel={() => setRemoving(false)}
        />
      ) : null}
    </div>
  );
}

const LOOK_MS = 3_000;
const AGAIN_MS = 1_500;

/** Its screen in a window, with where you are: Claude first, then your sites. */
export function ChromeWindow({ factory, target, close }: { readonly factory: FactoryView; readonly target: SignInTarget; readonly close: () => void }) {
  const { home: client } = useBeluga();
  const { chrome } = useFactoryChrome(factory);
  const at = useRef<HTMLDivElement>(null);
  const [screen, setScreen] = useState<ChromeScreen>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [connected, setConnected] = useState(false);
  const view = chrome?.[target];
  const ready = view?.state === 'ready';
  const mine = target === 'mine';
  // Said until it is signed in the first time.
  const [first] = useState(!ready);

  useEffect(() => {
    let gone = false;
    setError(undefined);
    void client.call('factory.chrome.open', factory.id, target).then(
      (v) => !gone && setScreen(v as ChromeScreen),
      (err: unknown) => !gone && setError(words(err)),
    );
    return () => void (gone = true);
  }, [client, factory.id, target, attempt]);

  // While it is open: it isn't stopped, and the sign-in to Claude is noticed.
  useEffect(() => {
    const t = setInterval(() => void askChrome(client, factory.id, target), LOOK_MS);
    return () => clearInterval(t);
  }, [client, factory.id, target]);

  useEffect(() => {
    const box = at.current;
    if (!box || !screen?.url) return;
    let over = false;
    const viewer = new RFB(box, screen.url, { credentials: { password: screen.password }, shared: true });
    viewer.scaleViewport = true;
    viewer.resizeSession = true;
    viewer.background = 'var(--surface-2)';
    viewer.qualityLevel = LOOKS.sharp.quality;
    viewer.compressionLevel = LOOKS.sharp.compression;
    viewer.addEventListener('connect', () => setConnected(true));
    viewer.addEventListener('disconnect', () => {
      setConnected(false);
      if (!over) setTimeout(() => !over && setAttempt((n) => n + 1), AGAIN_MS);
    });
    viewer.addEventListener('clipboard', (e) => void navigator.clipboard?.writeText((e as CustomEvent<{ text: string }>).detail.text).catch(() => undefined));
    const paste = (): void => void navigator.clipboard?.readText().then((text) => text && viewer.clipboardPasteFrom(text)).catch(() => undefined);
    box.addEventListener('focusin', paste);
    return () => {
      over = true;
      box.removeEventListener('focusin', paste);
      viewer.disconnect();
    };
  }, [screen]);

  return (
    <Sheet
      title={mine ? `Your Chrome on ${factory.name}` : `${factory.name}’s Own Chrome`}
      subtitle={mine ? 'Only you see this window. Your work there uses what you sign in to here.' : 'Admins see this window. The factory’s own whales use what is signed in here.'}
      icon="globe"
      close={close}
      className={s.sheet!}
      // Typed in that Chrome, it is that Chrome's.
      onEscape={(e) => at.current?.contains(document.activeElement) && e.preventDefault()}
      footer={
        <>
          <ol className={s.steps}>
            <li data-done={ready || undefined} data-now={!ready || undefined}>
              {ready ? <Icon name="check" size={12} /> : <b>1</b>}
              {mine ? 'Sign in to Claude, with the account you use there' : 'Sign in to Claude, with the factory’s own account'}
            </li>
            <li data-now={ready || undefined}>
              <b>2</b>
              {mine ? 'Sign in to the sites your work needs' : 'Sign in to the sites its whales need'}
            </li>
          </ol>
          <Button variant={ready ? 'primary' : undefined} onClick={close} data-chrome-done>
            {ready ? 'Done' : 'Later'}
          </Button>
        </>
      }
    >
      <div className={s.window} data-chrome-window={view?.state}>
        {first && mine ? <p className={s.note}>{`Everything on ${factory.name} runs under one login. Someone who can run commands there could read what this Chrome keeps, so leave your bank out.`}</p> : null}
        {view?.why ? <p className={s.note} role="alert">{view.why}.</p> : null}
        {error ? (
          <div className={s.waiting} role="alert">
            <span>{error}</span>
            <Button onClick={() => setAttempt((n) => n + 1)}>Try Again</Button>
          </div>
        ) : (
          <div className={s.frame}>
            <div ref={at} className={cx(s.screen, !connected && s.dim)} data-chrome-screen={connected || undefined} />
            {connected ? null : <div className={s.waiting}>{screen && !screen.url ? 'The window shows here in the Beluga app.' : 'Starting Chrome there…'}</div>}
          </div>
        )}
      </div>
    </Sheet>
  );
}
