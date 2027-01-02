import { useCallback, useEffect, useState } from 'react';
import { INSTALL_CHANGED, type PushState, webApp } from '@beluga/shared/web-app.js';
import { Button } from '../components/ui.js';
import { Row, Switch } from '../dialogs/settings-controls.js';
import { openInstall } from './WebAppLayer.js';

const NOTIFY_DETAIL: Readonly<Record<PushState, string>> = {
  on: 'What needs you reaches this phone or browser, also with Beluga closed. While you use your computer, it stays quiet.',
  off: 'What needs you, also with Beluga closed.',
  blocked: 'This browser blocks them for Beluga. Allow them in its settings for this page.',
  'needs-install': 'An iPhone sends them only to an app on the Home Screen: add Beluga to it first.',
  none: 'This browser can’t, or the page isn’t on https.',
};

/** Settings › Advanced › Web access, in a browser: Beluga on its Home Screen, and notifications (docs/web.md). */
export function ThisBrowserRows({ onError }: { onError: (message: string) => void }) {
  const app = webApp();
  const [push, setPush] = useState<PushState>();
  const look = useCallback(() => void app?.pushState().then(setPush, () => undefined), [app]);
  useEffect(() => {
    look();
    document.addEventListener(INSTALL_CHANGED, look);
    return () => document.removeEventListener(INSTALL_CHANGED, look);
  }, [look]);
  if (!app) return null;
  const turn = (on: boolean): void =>
    void (on ? app.pushOn() : app.pushOff())
      .catch((err: unknown) => onError(err instanceof Error ? err.message : String(err)))
      .then(look);
  return (
    <>
      {app.standalone ? null : (
        <Row label="Add to Home Screen" detail="Beluga as an app on this phone or computer: it opens at once, with no browser around it.">
          <Button onClick={openInstall}>{app.way() === 'prompt' ? 'Install…' : 'Show How…'}</Button>
        </Row>
      )}
      {push ? (
        <Row label="Notifications here" detail={NOTIFY_DETAIL[push]}>
          {push === 'on' || push === 'off' ? <Switch label="Notifications here" on={push === 'on'} onChange={turn} /> : <span />}
        </Row>
      ) : null}
    </>
  );
}
