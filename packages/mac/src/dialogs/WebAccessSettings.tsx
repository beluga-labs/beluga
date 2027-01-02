import { useCallback, useEffect, useState } from 'react';
import type { BelugaClient } from '@beluga/ipc/client.js';
import { Alert } from '../components/Alert.js';
import { Icon } from '../components/Icon.js';
import { Button } from '../components/ui.js';
import { publishedPage, webServed } from '../lib/boot.js';
import { inPhoneApp } from '../lib/phone-app.js';
import { copyText } from '../lib/copy.js';
import { useClock } from '../lib/window-active.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { QrCode } from '../network/QrCode.js';
import { ago } from '../phone/phone-model.js';
import p from '../phone/phone.module.css';
import { Group, Row, Select, Switch } from './settings-controls.js';
import { WebPasswordForm } from './WebPasswordForm.js';
import s from './settings.module.css';
import w from './web-password.module.css';
import { ThisBrowserRows } from '../web/ThisBrowserRows.js';
import { ConnectPhoneRow } from '../phone/connect/ConnectPhone.js';
import { OpeningWay } from '../phone/connect/WaySteps.js';

type WebApi = BelugaClient['api']['web'];
type Status = Awaited<ReturnType<WebApi['sessions.list']>>;
type Link = Awaited<ReturnType<WebApi['link']>>;
type Ways = Awaited<ReturnType<WebApi['ways']>>;
/** How browsers reach Beluga: this computer (and an SSH tunnel to it), the tailnet, or from anywhere: at an address that stays, or a link that needs no account. */
type Way = 'local' | 'tailscale' | 'funnel' | 'public';
const isPublic = (way: Way): boolean => way === 'public' || way === 'funnel';

/** How often the list refreshes while it shows (last seen moves; a browser may join; a public address may move). */
const REFRESH_MS = 10_000;
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const wayOf = (st: Status | undefined): Way => (st?.public ? 'public' : st?.funnel ? 'funnel' : st?.tailscale ? 'tailscale' : 'local');

/** What each way means, under the choice. */
function wayDetail(way: Way, st: Status | undefined): string {
  if (way === 'tailscale') return st?.tailscale?.login ? `Your own Tailscale login (${st.tailscale.login}) gets in without a link, on any of your devices${st.password.set ? ', once it gives the password' : ''}. Others on your tailnet need one.` : 'Only your tailnet reaches it (Tailscale Serve). Each browser needs a link.';
  if (way === 'funnel') return 'Works from anywhere, and the address never changes, so Beluga can be added to a phone’s Home Screen. A browser needs a link and your password; the address alone shows nothing. Tailscale passes the traffic on encrypted and can’t read it.';
  if (way === 'public') return 'Works from anywhere, with no account. The address changes when the link restarts, so don’t add it to a Home Screen. A browser needs a link and your password. It goes through Cloudflare, which could read it.';
  return 'This computer’s browsers, or another computer through SSH: beluga connect you@this-computer. Nothing is opened to the network.';
}

/** A browser signs itself out (a borrowed computer): Beluga forgets it, and it forgets Beluga. */
async function signOutHere(): Promise<void> {
  const res = await fetch('/sign-out', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Beluga didn’t sign this browser out. Try again.');
  location.replace('/');
}

/**
 * Settings › Advanced › Web access (BLG-650, BLG-659): your whole Beluga in any browser, off until
 * you turn it on. One switch, then how browsers reach it: this computer only, your tailnet
 * (offered when Tailscale is installed and logged in) or a public link; a join link as a QR with
 * Copy; the password each browser must give too (BLG-1997), which the public link can't do without;
 * the browsers let in, each with Remove. A browser itself only sees the list: who gets in is
 * decided from the Mac app or `beluga web` (BLG-653).
 */
export function WebAccessSettings() {
  const { client } = useBeluga();
  const [status, setStatus] = useState<Status>();
  const [ways, setWays] = useState<Ways>({});
  const [link, setLink] = useState<Link>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  /** The password's form is open: on its own, or on the way to a public address. */
  const [asking, setAsking] = useState<'password' | 'public' | 'funnel'>();
  const [removing, setRemoving] = useState(false);
  /** A way in being opened, step by step (a phone's has its own sheet). */
  const opening = useApp((st) => (st.webConnect?.phone ? undefined : st.webConnect?.way), sameDeep);
  const [now, setNow] = useState(Date.now());
  const manage = !webServed();

  const refresh = useCallback(() => {
    client.api.web['sessions.list']().then(
      (st) => {
        setStatus(st);
        setNow(Date.now());
      },
      (err: unknown) => setError(errorText(err)),
    );
  }, [client]);

  // Every REFRESH_MS while you're looking (the clock rests while the window is hidden), and at once when you look back.
  const tick = useClock(true, REFRESH_MS);
  useEffect(() => refresh(), [refresh, tick]);
  useEffect(() => {
    if (manage) void client.api.web.ways().then(setWays, () => undefined);
  }, [client, manage]);

  const run = async (doing: string, work: () => Promise<unknown>): Promise<void> => {
    setBusy(doing);
    setError(undefined);
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(undefined);
      refresh();
    }
  };

  const show = (next: Link | undefined): void => {
    setCopied(false);
    setLink(next);
  };

  const on = status?.on ?? false;
  const way = wayOf(status);

  const turn = (want: boolean): Promise<void> =>
    want
      ? run('Opening…', async () => show(await client.api.web.link()))
      : run('Closing…', async () => {
          show(undefined);
          await client.api.web.stop();
        });

  const choose = (next: Way, hasPassword = status?.password.set ?? false): Promise<void> => {
    if ((next === 'public' || next === 'funnel') && !hasPassword) {
      setAsking(next);
      return Promise.resolve();
    }
    setAsking(undefined);
    return run(next === 'local' ? 'Closing the other ways in…' : 'Opening…', async () => {
      show(undefined);
      if (way === 'tailscale' && next !== 'tailscale') await client.api.web.tailscale(false);
      if (way === 'funnel' && next !== 'funnel') await client.api.web.funnel(false);
      if (way === 'public' && next !== 'public') await client.api.web.public(false);
      if (next === 'tailscale') show((await client.api.web.tailscale(true))?.link);
      else if (next === 'funnel') show((await client.api.web.funnel(true))?.link);
      else if (next === 'public') show((await client.api.web.public(true))?.link);
      else show(await client.api.web.link());
    });
  };

  const newLink = (): Promise<void> => run('Making a link…', async () => show(await client.api.web.link(way === 'local' ? undefined : { via: way })));

  const live = link && link.expiresAt > now ? link : undefined;
  const sessions = status?.sessions ?? [];
  const address = way === 'tailscale' ? status?.tailscale?.url : way === 'funnel' ? status?.funnel?.url : way === 'public' ? status?.public?.url : status?.url;
  const password = status?.password;
  const closed = isPublic(way) && password?.set === false;
  const reopening = way === 'public' && status?.public && status.public.state !== 'on';
  const options = [
    { value: 'local' as const, label: 'This computer only' },
    ...(ways.tailscale || way === 'tailscale' ? [{ value: 'tailscale' as const, label: 'Tailscale' }] : []),
    ...(ways.tailscale || way === 'funnel' ? [{ value: 'funnel' as const, label: 'Public, steady address' }] : []),
    { value: 'public' as const, label: 'Public link' },
  ];
  return (
    <Group title="Web access">
      {manage ? <ConnectPhoneRow main={!on} /> : null}
      <Row label="Open Beluga in a browser" detail={manage ? 'Each browser gets in with its own link. You can remove it any time.' : 'Browsers are let in and removed from the Beluga app, or with beluga web on the computer Beluga runs on.'}>
        {manage ? <Switch on={on} onChange={(v) => void turn(v)} label="Open Beluga in a browser" /> : <span />}
      </Row>
      {manage && on ? (
        <>
          <Row label="Reached from" detail={wayDetail(way, status)}>
            <Select label="How browsers reach Beluga" value={way} options={options} disabled={!!busy} onChange={(v) => void choose(v)} />
          </Row>
          <Row
            label="Password"
            detail={
              password?.set
                ? `${password.setAt ? `Set ${ago(password.setAt, now)}. ` : ''}Every browser gives it with its link, and again after 12 hours away or a week.`
                : closed
                  ? 'The public address stays closed until you set one.'
                  : 'Besides its link, a browser then has to give this. A public address needs one.'
            }
          >
            <span className={w.control}>
              {password?.set && !isPublic(way) ? (
                <Button variant="quiet" disabled={!!busy} onClick={() => setRemoving(true)}>
                  Remove
                </Button>
              ) : null}
              <Button variant={closed ? 'primary' : 'plain'} icon="lock" disabled={!!busy || !!asking} onClick={() => setAsking('password')}>
                {password?.set ? 'Change…' : 'Set Password…'}
              </Button>
            </span>
          </Row>
          {asking ? (
            <WebPasswordForm
              api={client.api.web}
              changing={password?.set ?? false}
              {...(asking !== 'password' ? { saveLabel: 'Save and Open It' } : {})}
              onCancel={() => setAsking(undefined)}
              onSaved={() => {
                const next = asking;
                setAsking(undefined);
                refresh();
                if (next !== 'password') void choose(next, true);
              }}
            />
          ) : null}
          {address ? (
            <Row label="Address" detail={way === 'local' ? 'Only this computer reaches it.' : 'Without a link it shows only a page that asks for one.'}>
              <code className={s.webLink} title={address}>
                {address}
              </code>
            </Row>
          ) : reopening ? (
            <Row label="Address" detail="Cloudflare dropped the last one: a new address is on its way.">
              <span />
            </Row>
          ) : null}
          <Row label="Let a browser in" detail={
              password?.set ? 'A link works once, for 10 minutes, with your password.' : 'A link works once, for 10 minutes. Anyone with it can get in: send it only to yourself.'
            }>
            <Button variant={sessions.length ? 'plain' : 'primary'} icon="link" disabled={!!busy || closed} onClick={() => void newLink()}>
              New Link
            </Button>
          </Row>
        </>
      ) : null}
      {opening ? <OpeningWay way={opening} /> : busy ? <div className={s.webBusy}>{busy}</div> : null}
      {manage && on && live ? (
        <div className={s.webQr}>
          <QrCode text={live.url} size={132} label="Scan to open Beluga in your phone's browser" />
          <div className={s.webQrText}>
            <span>Open this link in the browser, or scan it with your phone. It works once, until {new Date(live.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</span>
            <span className={s.pictureRow}>
              <code className={s.webLink} title={live.url}>
                {live.url}
              </code>
              <Button
                size="small"
                icon={copied ? 'check' : 'copy'}
                onClick={() =>
                  void copyText(live.url).then(
                    () => setCopied(true),
                    (err: unknown) => setError(errorText(err)),
                  )
                }
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </span>
          </div>
        </div>
      ) : null}
      {error ? <div className={p.error}>{error}</div> : null}
      {manage ? null : <ThisBrowserRows onError={setError} />}
      {publishedPage() ? (
        <Row label="Your computers" detail="This phone can open Beluga on more than one. Each keeps its own things.">
          <Button onClick={() => location.assign('/?computers')}>Switch</Button>
        </Row>
      ) : null}
      {/* In the phone app it isn't a browser let in: the computer's Settings › Phone turns it off. */}
      {manage || inPhoneApp() ? null : (
        <Row label="This browser" detail="On a computer that isn’t yours, sign out when you’re done. It needs a new link to come back.">
          <Button disabled={!!busy} onClick={() => void run('Signing out…', signOutHere)}>
            Sign Out
          </Button>
        </Row>
      )}
      {removing ? (
        <Alert
          title="Remove the password?"
          message="Every browser is signed out, and a join link alone lets one in again."
          tone="caution"
          icon="lock"
          confirm={{
            label: 'Remove Password',
            destructive: true,
            onClick: () => {
              setRemoving(false);
              setAsking(undefined);
              void run('Removing…', () => client.api.web['password.clear']());
            },
          }}
          onCancel={() => setRemoving(false)}
        />
      ) : null}
      {on || sessions.length ? (
        <div className={p.inSettings}>
          <div className={p.devices} aria-label="Browsers let in" role="list">
            {sessions.length === 0 ? (
              <div className={p.empty}>No browsers yet.</div>
            ) : (
              sessions.map((b) => (
                <div key={b.id} className={p.device} role="listitem">
                  <div className={p.deviceHead}>
                    <span className={p.deviceMark} aria-hidden="true">
                      <Icon name="globe" size={16} />
                    </span>
                    <span className={p.deviceText}>
                      <span className={p.deviceName}>{b.name}</span>
                      <span className={p.dim}>
                        Let in {ago(b.createdAt, now)} · seen {ago(b.lastSeenAt, now)}
                        {b.locked ? ' · locked, needs the password' : ''}
                      </span>
                    </span>
                    {manage ? (
                      <Button size="small" variant="quiet" disabled={!!busy} aria-label={`Remove ${b.name}`} onClick={() => void run('Removing…', () => client.api.web['sessions.revoke'](b.id))}>
                        Remove
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
    </Group>
  );
}
