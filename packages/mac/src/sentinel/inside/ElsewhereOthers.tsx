import type { ReactNode } from 'react';
import { CONNECTED_APPS, type ConnectedApp, type OutsideAppView, canGoOutside, howToAsk } from '@beluga/core/outside/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { readsPrivate } from '@beluga/core/sentinel/clone.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { OUTSIDE_NAMES, type OutsideApp } from '@beluga/shared/outside.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Switch } from '../../dialogs/settings-controls.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { openSettings } from '../../lib/native-routes.js';
import { outsideStatus } from '../../lib/outside.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './elsewhere-others.module.css';

/**
 * Where it can be talked to outside Beluga, besides Slack: a row for each of GitHub, Linear, Discord
 * and Telegram (docs/outside.md). Every one starts off. Whether others there may ask it is one switch
 * for all apps, and not here.
 */
export function ElsewhereOthers({ item }: { readonly item: Sentinel }) {
  const view = useApp((st) => st.outside);
  if (!canGoOutside(item)) return null;
  return CONNECTED_APPS.map((app) => <OneApp key={app} item={item} app={app} view={view[app]} />);
}

/** Its reach with `app` on or off. The first one on: others may ask, unless it reads what is private. */
function reachWith(item: Sentinel, app: OutsideApp, on: boolean): { apps: OutsideApp[]; others: boolean } {
  const apps = (item.outside?.apps ?? []).filter((x) => x !== app);
  return { apps: on ? [...apps, app] : apps, others: item.outside?.others ?? !readsPrivate(item) };
}

const FIRST: Readonly<Record<ConnectedApp, string>> = {
  github: 'I answer in comments on issues and pull requests. Connect GitHub first.',
  linear: 'I answer in comments on issues. Connect Linear first.',
  discord: 'I answer in your server, through a bot you make once.',
  telegram: 'I answer in a chat or a group, through a bot you make once.',
};

function OneApp({ item, app, view }: { readonly item: Sentinel; readonly app: ConnectedApp; readonly view: OutsideAppView }) {
  const a = useSentinelActions();
  const { ui } = useBeluga();
  const on = item.outside?.apps.includes(app) ?? false;
  const connected = view.link !== 'off';
  const status = outsideStatus(app, view);
  const noRepo = app === 'github' && connected && !view.repos?.length;
  const listens = status.tone === 'ok' && !noRepo;
  const ask = howToAsk(app, botOf(item).name, view);
  const says = !connected ? FIRST[app] : noRepo ? 'No repository is picked yet.' : !on ? `Let me answer there when you write “${ask}”.` : listens ? `Write “${ask}” and what you want to know.` : status.words;
  const needsYou = connected && (noRepo || (on && !listens && view.link !== 'connecting' && view.link !== 'standby'));
  return (
    <AppRow mark={<Icon name={app} size={18} />} name={OUTSIDE_NAMES[app]} says={says} trouble={on && status.tone === 'error'}>
      {!connected || needsYou ? (
        <Button size="small" onClick={() => openSettings(ui, 'outside')}>
          Set Up…
        </Button>
      ) : null}
      {connected || on ? <Switch label={`${botOf(item).name} on ${OUTSIDE_NAMES[app]}`} on={on} onChange={(v) => void a.act(() => a.api.outside(item.id, reachWith(item, app, v)))} /> : null}
    </AppRow>
  );
}

/** One app: its mark, how I am there, and what you can do about it. */
function AppRow({ mark, name, says, trouble, children }: { readonly mark: ReactNode; readonly name: string; readonly says: ReactNode; readonly trouble?: boolean; readonly children?: ReactNode }) {
  return (
    <div className={s.app} role="group" aria-label={name}>
      <span className={s.mark}>{mark}</span>
      <div className={s.words}>
        <strong>{name}</strong>
        <span role="status" data-trouble={trouble || undefined}>{says}</span>
      </div>
      <div className={s.control}>{children}</div>
    </div>
  );
}
