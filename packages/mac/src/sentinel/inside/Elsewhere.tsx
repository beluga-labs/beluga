import { type ReactNode, useEffect, useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { readsPrivate } from '@beluga/core/sentinel/clone.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { whalesIn } from '@beluga/core/slack/model.js';
import type { WhaleInSlack } from '@beluga/core/slack/whales/model.js';
import { SlackMark } from '../../components/SlackMark.js';
import { Button } from '../../components/ui.js';
import { Select, Switch } from '../../dialogs/settings-controls.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { openSettings } from '../../lib/native-routes.js';
import { openExternal } from '../../lib/system.js';
import { useSentinelActions } from '../use-sentinel.js';
import f from './inside.module.css';
import s from './elsewhere.module.css';

/**
 * Where else it can be talked to (docs/sentinel-bots.md, Talked to from outside): a row per app. Every
 * whale starts with none. Under them, what counts for all of them: whether others there may ask it.
 */
export function Elsewhere({ item }: { readonly item: Sentinel }) {
  const a = useSentinelActions();
  // A friend's whale, and one that lives on a factory, is talked to in Beluga only.
  if (item.friend || item.from || item.askedBy) return null;
  const { outside } = item;
  return (
    <section className={f.block} aria-label="Where else I am">
      <h3 className={f.title}>Where else I am</h3>
      <div className={s.rows}>
        <InSlack item={item} />
        {/* The other apps' rows (GitHub, Linear, Discord, Telegram) go here, each an AppRow: ElsewhereOthers.tsx. */}
      </div>
      {outside ? (
        <label className={s.sub}>
          <span>
            Others there may ask what I found
            <small>{outside.others ? 'They hear only what my last reports say, and can start nothing.' : readsPrivate(item) ? 'Off, because I read private things. I answer only you.' : 'I answer only you.'}</small>
          </span>
          <Switch on={outside.others} onChange={(others) => void a.act(() => a.api.outside(item.id, { apps: [...outside.apps], others }))} label="Others there may ask what I found" />
        </label>
      ) : null}
    </section>
  );
}

/** One app: its mark, how I am there, and what you can do about it. `under`: what belongs to this app only. */
export function AppRow({ mark, name, says, trouble, children, under }: { readonly mark: ReactNode; readonly name: string; readonly says: ReactNode; readonly trouble?: boolean; readonly children?: ReactNode; readonly under?: ReactNode }) {
  return (
    <div className={s.app} role="group" aria-label={name}>
      <span className={s.mark}>{mark}</span>
      <div className={s.words}>
        <strong>{name}</strong>
        <span role="status" data-trouble={trouble || undefined}>{says}</span>
      </div>
      <div className={s.control}>{children}</div>
      {under ? <div className={s.under}>{under}</div> : null}
    </div>
  );
}

const SAYS: Readonly<Record<WhaleInSlack['state'], (w: WhaleInSlack) => string>> = {
  adding: (w) => w.problem ?? 'Slack is making my user…',
  approval: () => 'Waiting for your Slack admin. Once they say yes, I join by myself.',
  on: (w) => w.problem ?? `I’m @${w.name} there. Mention me in a channel, or write to me.`,
  leaving: (w) => w.problem ?? 'I’m leaving Slack…',
  unsure: (w) => w.problem ?? '',
  left: (w) => w.problem ?? '',
};
const URL_SAYS: Readonly<Partial<Record<WhaleInSlack['state'], string>>> = { approval: 'Ask the Admin', unsure: 'Open Slack Apps', left: 'Open the App' };

function InSlack({ item }: { readonly item: Sentinel }) {
  const api = useApi();
  const { client, ui } = useBeluga();
  const connected = useApp((st) => st.slack.link !== 'off');
  const whales = useApp((st) => whalesIn(st.slack));
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const there = whales.each[item.id];
  const join = async (): Promise<void> => {
    setBusy(true);
    setRefused('');
    const r = await api.slack.addWhale(item.id).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    if (!r.ok) setRefused(r.error);
    setBusy(false);
  };
  const leave = (): void => {
    setRefused('');
    void api.slack.removeWhale(item.id).catch((e: unknown) => toast(client, e instanceof Error ? e.message : String(e), 'error'));
  };
  const mark = <SlackMark size={18} />;
  const setUp = (
    <Button size="small" onClick={() => openSettings(ui, 'slack')}>
      Set Up…
    </Button>
  );
  if (!connected) {
    return (
      <AppRow mark={mark} name="Slack" says="I can have a name and face of my own there. Connect Slack first.">
        {setUp}
      </AppRow>
    );
  }
  const reports = <Reports item={item} />;
  if (!whales.ready && !there) {
    return (
      <AppRow mark={mark} name="Slack" says={whales.by ? `${whales.by} has the key that makes Slack users for whales. I can still send my reports there as @Beluga.` : 'I can have a name and face of my own there. You set that up once.'} under={reports}>
        {whales.by ? null : setUp}
      </AppRow>
    );
  }
  if (there?.state === 'unsure' || there?.state === 'left') {
    return (
      <AppRow
        mark={mark}
        name="Slack"
        trouble
        says={SAYS[there.state](there)}
        under={
          <div className={s.ways}>
            <Button size="small" icon="external" onClick={() => void openExternal(there.url!)}>
              {URL_SAYS[there.state]}
            </Button>
            <Button size="small" variant="quiet" onClick={leave}>
              {there.state === 'left' ? 'It’s Deleted' : 'Leave It'}
            </Button>
            {there.state === 'unsure' ? (
              <Button size="small" variant="quiet" disabled={busy} onClick={() => void join()}>
                Try Again
              </Button>
            ) : null}
          </div>
        }
      />
    );
  }
  const on = busy || (there !== undefined && there.state !== 'leaving');
  // What Slack refused is said again by the row's own state while that is still there.
  const trouble = Boolean((there?.problem ?? refused) && !busy);
  return (
    <AppRow
      mark={mark}
      name="Slack"
      trouble={trouble}
      says={busy ? 'Slack is making my user…' : there ? SAYS[there.state](there) : refused || `I join your workspace as @${botOf(item).name}, with my own face.`}
      under={
        <>
          {there?.state === 'approval' && there.url ? (
            <div className={s.ways}>
              <Button size="small" icon="external" onClick={() => void openExternal(there.url!)}>
                {URL_SAYS.approval}
              </Button>
            </div>
          ) : there?.state === 'adding' && there.problem && !busy ? (
            <div className={s.ways}>
              <Button size="small" onClick={() => void join()}>
                Try Now
              </Button>
            </div>
          ) : there?.state === 'on' && there.dm ? (
            <div className={s.ways}>
              <Button size="small" icon="external" onClick={() => void openExternal(there.dm!)}>
                Write to Me There
              </Button>
            </div>
          ) : null}
          {there?.state === 'on' || item.outside?.apps.includes('slack') ? reports : null}
        </>
      }
    >
      <Switch on={on} onChange={(v) => (busy ? undefined : v ? void join() : leave())} label={`${botOf(item).name} in Slack`} />
    </AppRow>
  );
}

/** Where its reports go: a channel it is in, or one @Beluga is in. */
function Reports({ item }: { readonly item: Sentinel }) {
  const api = useApi();
  const a = useSentinelActions();
  const to = useApp((st) => whalesIn(st.slack).reports[item.id]);
  const [channels, setChannels] = useState<ReadonlyArray<{ readonly id: string; readonly name: string; readonly private: boolean }>>([]);
  useEffect(() => {
    let here = true;
    api.slack.whaleChannels(item.id).then((c) => here && setChannels(c), () => undefined);
    return () => void (here = false);
  }, [api, item.id, item.outside]);
  const all = to && !channels.some((c) => c.id === to.id) ? [{ ...to, private: false }, ...channels] : channels;
  const pick = (id: string): void => {
    const channel = all.find((c) => c.id === id);
    void a.act(() => api.slack.setWhaleReports(item.id, channel ? { id: channel.id, name: channel.name } : null));
  };
  return (
    <div className={s.sub}>
      <span>
        Send my reports to
        {all.length ? null : <small>Invite me or @Beluga to a channel, and it shows here.</small>}
      </span>
      <Select size="small" label="Send my reports to" value={to?.id ?? ''} options={[{ value: '', label: 'No channel' }, ...all.map((c) => ({ value: c.id, label: c.private ? c.name : `#${c.name}` }))]} onChange={pick} />
    </div>
  );
}
