import { CONNECTED_APPS, type ConnectedApp, type OutsideAppView, canGoOutside, howToAsk } from '@beluga/core/outside/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { readsPrivate } from '@beluga/core/sentinel/clone.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { OUTSIDE_NAMES, type OutsideApp, type OutsideReach } from '@beluga/shared/outside.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Switch } from '../../dialogs/settings-controls.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { outsideStatus } from '../../lib/outside.js';
import { useSentinelActions } from '../use-sentinel.js';
import f from './inside.module.css';
import s from './elsewhere-others.module.css';

/**
 * Where it can be talked to outside Beluga, besides Slack: a row for each of GitHub, Linear, Discord
 * and Telegram (docs/outside.md), and whether others there may ask it. Every one starts off.
 */

/** Its reach with `app` on or off. The first one on: others may ask, unless it reads what is private. */
export function reachWith(item: Sentinel, app: OutsideApp, on: boolean): OutsideReach {
  const was = item.outside ?? { apps: [], others: !readsPrivate(item) };
  const apps = was.apps.filter((x) => x !== app);
  return { apps: on ? [...apps, app] : apps, others: was.others };
}

/** The section on its own: heading, the four apps, and who may ask. */
export function ElsewhereOthers({ item }: { readonly item: Sentinel }) {
  if (!canGoOutside(item)) return null;
  return (
    <section className={f.block} aria-label="Where else I answer">
      <h3 className={f.title}>Where else I answer</h3>
      <div>
        <ElsewhereRows item={item} />
        <OthersMayAsk item={item} />
      </div>
    </section>
  );
}

/** The four rows, for a list that has more of them. */
export function ElsewhereRows({ item }: { readonly item: Sentinel }) {
  const view = useApp((st) => st.outside);
  return CONNECTED_APPS.map((app) => <AppRow key={app} item={item} app={app} view={view[app]} />);
}

function AppRow({ item, app, view }: { readonly item: Sentinel; readonly app: ConnectedApp; readonly view: OutsideAppView }) {
  const a = useSentinelActions();
  const { ui } = useBeluga();
  const on = item.outside?.apps.includes(app) ?? false;
  const connected = view.link !== 'off';
  const status = outsideStatus(app, view);
  // GitHub with no repository picked hears nothing, though all else is there.
  const waits = on && connected && (status.tone !== 'ok' || (app === 'github' && !view.repos?.length));
  const setUp = (): void => ui.patch({ settings: 'outside' });
  return (
    <div className={s.row} role="group" aria-label={OUTSIDE_NAMES[app]}>
      <Icon name={app} size={17} />
      <span className={s.label}>
        <span translate="no">{OUTSIDE_NAMES[app]}</span>
        {on && !connected ? <small>Not connected on this computer</small> : waits ? <small>{app === 'github' && !view.repos?.length ? 'No repository is picked yet' : status.words}</small> : on ? <small translate="no" className={s.how}>{howToAsk(app, botOf(item).name, view)} …</small> : null}
      </span>
      {!connected ? (
        <Button size="small" variant="quiet" onClick={setUp}>
          Connect…
        </Button>
      ) : waits && status.tone !== 'ok' && view.link !== 'connecting' ? (
        <Button size="small" variant="quiet" onClick={setUp}>
          Open Settings
        </Button>
      ) : null}
      {connected || on ? <Switch label={`Answer on ${OUTSIDE_NAMES[app]}`} on={on} onChange={(v) => void a.act(() => a.api.outside(item.id, { ...reachWith(item, app, v), apps: [...reachWith(item, app, v).apps] }))} /> : null}
    </div>
  );
}

/** One switch for all the places it can be talked to: nothing while there are none. */
export function OthersMayAsk({ item }: { readonly item: Sentinel }) {
  const a = useSentinelActions();
  const reach = item.outside;
  if (!reach?.apps.length) return null;
  return (
    <div className={s.row} role="group" aria-label="Others may ask me">
      <Icon name="people" size={17} />
      <span className={s.label}>
        Others there may ask me
        <small>{!reach.others ? 'Only you can talk to me there' : readsPrivate(item) ? 'I read private things of yours, and I answer them from what I found' : 'I answer them from what I found, and do nothing for them'}</small>
      </span>
      <Switch label="Others there may ask me" on={reach.others} onChange={(others) => void a.act(() => a.api.outside(item.id, { apps: [...reach.apps], others }))} />
    </div>
  );
}
