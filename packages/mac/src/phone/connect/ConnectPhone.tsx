import * as Dialog from '@radix-ui/react-dialog';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import type { DeviceView } from '../../../../../src/companion/protocol.js';
import { type PhoneView, type WebConnectState, hasHome } from '@beluga/shared/web-connect.js';
import { phoneWords } from '@beluga/shared/web-connect-words.js';
import type { Mood } from '@beluga/shared/creature.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Button, IconButton, cx } from '../../components/ui.js';
import { useCopied } from '../../components/use-copied.js';
import { Row } from '../../dialogs/settings-controls.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { sameDeep } from '../../lib/stable.js';
import { openExternal } from '../../lib/system.js';
import { useClock } from '../../lib/window-active.js';
import { QrCode } from '../../network/QrCode.js';
import { errorText, quietly } from '../../network/use-net.js';
import { Creature } from '../../sentinel/bot/Creature.js';
import { Pairing } from '../Phone.js';
import { StepList, type StepLine, Trouble, wayLines } from './WaySteps.js';
import s from './connect.module.css';

/**
 * Connect a Phone (docs/web.md): one sheet with the two ways there are, the phone's browser and the Beluga app. The
 * browser's runs in the daemon (daemon/web-connect.ts): it opens a way in, shows a code that always works and follows
 * the phone to its Home Screen. Closing the sheet stops nothing; this only shows how it goes.
 */

const ANDROID_APP_URL = 'https://github.com/beluga-labs/beluga/releases/latest';
const WHALE = { species: 'beluga', tint: 'steel', wears: 'nothing' } as const;

const useConnect = (): WebConnectState => useApp((st) => st.webConnect, sameDeep) ?? {};
type Way = 'browser' | 'app';

/** The row that opens it, in Settings › Devices › Phone and › Advanced › Web access; while one runs, how it goes. */
export function ConnectPhoneRow({ main = true }: { readonly main?: boolean }) {
  const { phone, way } = useConnect();
  const pairing = useApp((st) => st.companion.pairing !== undefined);
  const [open, setOpen] = useState(false);
  const going = phone && phone.at !== 'done';
  const now = useClock(going === true && phone.at === 'way', 1000);
  const line = going ? (phone.at === 'way' ? (way?.trouble ? 'Trying again by itself…' : `${wayLines(way, now).find((l) => l.state === 'now')?.text ?? 'Opening a secure way in'}…`) : phoneWords(phone)) : undefined;
  return (
    <>
      <Row label="Connect a phone" detail={line ?? 'Your whole Beluga on an iPhone or an Android phone. Scan one code, and it leads you through the rest.'}>
        <Button variant={main && !going ? 'primary' : 'plain'} icon="phone" onClick={() => setOpen(true)}>
          {going || pairing ? 'Show' : 'Connect a Phone…'}
        </Button>
      </Row>
      {open ? <ConnectPhone onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function ConnectPhone({ onClose }: { readonly onClose: () => void }) {
  const { client } = useBeluga();
  const { phone } = useConnect();
  const pairing = useApp((st) => st.companion.pairing !== undefined);
  const [picked, setPicked] = useState<Way | undefined>(phone ? 'browser' : pairing ? 'app' : undefined);
  const close = (): void => {
    // It's there: nothing is left to follow.
    if (phone?.at === 'done') void client.api.web['connect.stop']();
    onClose();
  };
  return (
    <Dialog.Root open onOpenChange={(v) => (v ? undefined : close())}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content className={s.sheet} aria-describedby={undefined} onOpenAutoFocus={(e) => e.preventDefault()}>
          {picked === 'browser' ? <InBrowser onBack={() => setPicked(undefined)} onClose={close} /> : picked === 'app' ? <WithApp onBack={() => setPicked(undefined)} /> : <Ways onPick={setPicked} />}
          <Dialog.Close asChild>
            <IconButton className={s.close} icon="x" label="Close" />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Head({ title, children, mood, onBack }: { readonly title: string; readonly children?: ReactNode; readonly mood?: Mood; readonly onBack?: (() => void) | undefined }) {
  return (
    <header className={s.head}>
      {onBack ? <IconButton icon="back" label="Back" onClick={onBack} /> : null}
      <div className={s.headText}>
        <Dialog.Title className={s.title}>{title}</Dialog.Title>
        {children ? <p className={s.lead}>{children}</p> : null}
      </div>
      {mood ? <Creature bot={WHALE} mood={mood} size={72} className={s.whale!} /> : null}
    </header>
  );
}

const WAYS: ReadonlyArray<{ readonly way: Way; readonly icon: IconName; readonly title: string; readonly detail: string }> = [
  { way: 'browser', icon: 'globe', title: 'In the phone’s browser', detail: 'iPhone or Android. Nothing to install: scan a code, type a password, and Beluga goes on your Home Screen.' },
  { way: 'app', icon: 'phone', title: 'With the Beluga app', detail: 'Android. It also has widgets, and your agent can use the phone when you let it.' },
];

function Ways({ onPick }: { readonly onPick: (way: Way) => void }) {
  return (
    <>
      <Head title="Connect a phone" mood="idle">
        See what your agents do, answer them and start work from anywhere.
      </Head>
      <div className={s.ways}>
        {WAYS.map((w) => (
          <button key={w.way} type="button" className={s.way} onClick={() => onPick(w.way)}>
            <Icon name={w.icon} size={20} />
            <span className={s.wayText}>
              <strong>{w.title}</strong>
              <span>{w.detail}</span>
            </span>
            <Icon name="chevronRight" size={12} />
          </button>
        ))}
      </div>
    </>
  );
}

function WithApp({ onBack }: { readonly onBack: () => void }) {
  const { client } = useBeluga();
  const now = useClock(true, 30_000);
  const open = useApp((st) => st.companion.pairing !== undefined);
  const phones = useApp((st) => st.companion.devices, sameDeep) as readonly DeviceView[];
  // The phones there were: one more is the one that was just paired.
  const [were] = useState(() => new Set(phones.map((d) => d.id)));
  const made = phones.find((d) => !were.has(d.id));
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || open || phones.length >= 4) return;
    asked.current = true;
    void quietly(client, client.api.companion['pair.start']()).catch(() => undefined);
  }, [client, open, phones.length]);
  if (made)
    return (
      <>
        <Head title={`${made.name} is connected`} mood="happy">
          Beluga on it shows what your agents do from now on.
        </Head>
        <div className={s.foot} />
      </>
    );
  return (
    <>
      <Head title="With the Beluga app" onBack={onBack}>
        Open Beluga on the phone and scan this code with it.
      </Head>
      <div className={s.pairing}>
        <Pairing now={now} />
      </div>
      <div className={s.foot}>
        <span className={s.quiet}>Not on the phone yet?</span>
        <Button variant="quiet" icon="download" onClick={() => void openExternal(ANDROID_APP_URL)}>
          Get the Android App
        </Button>
      </div>
    </>
  );
}

function InBrowser({ onBack, onClose }: { readonly onBack: () => void; readonly onClose: () => void }) {
  const { client } = useBeluga();
  const { phone } = useConnect();
  const [needs, setNeeds] = useState<boolean>();
  const [error, setError] = useState<string>();
  /** Chosen here a moment ago: shown again while the phone asks for it, and nowhere else. */
  const [chosen, setChosen] = useState<string>();
  const began = useRef(false);
  const start = (password?: string): Promise<void> => {
    setError(undefined);
    return quietly(client, client.api.web['connect.start'](...(password ? ([{ password }] as const) : ([] as const)))).then(() => undefined);
  };
  useEffect(() => {
    if (began.current || phone) return;
    began.current = true;
    const begin = async (): Promise<void> => ((await client.api.web['sessions.list']()).password.set ? start() : setNeeds(true));
    begin().catch((err: unknown) => setError(errorText(err)));
  }, [client, phone]);
  if (phone) return <Following phone={phone} chosen={chosen} onClose={onClose} />;
  if (needs)
    return (
      <ChoosePassword
        onBack={onBack}
        onUse={async (password) => {
          await start(password);
          setChosen(password);
        }}
      />
    );
  return (
    <>
      <Head title="Connect a phone" mood="working" onBack={onBack} />
      {error ? (
        <div className={s.trouble} role="alert">
          <span>{error}</span>
          <Button size="small" onClick={() => void start().catch((err: unknown) => setError(errorText(err)))}>
            Try Again
          </Button>
        </div>
      ) : (
        <StepList lines={wayLines(undefined, 0)} label="Connecting a phone" />
      )}
      <div className={s.foot} />
    </>
  );
}

/** The way in works from anywhere, so the phone gives a password once. One is ready. */
function ChoosePassword({ onBack, onUse }: { readonly onBack: () => void; readonly onUse: (password: string) => Promise<void> }) {
  const { client } = useBeluga();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const suggest = (): void => void client.api.web['password.suggest']().then((p) => (setValue(p), setError(undefined)), () => undefined);
  useEffect(suggest, [client]);
  const use = (e: FormEvent): void => {
    e.preventDefault();
    if (busy || !value) return;
    setBusy(true);
    onUse(value).catch((err: unknown) => {
      setError(errorText(err));
      setBusy(false);
      field.current?.focus();
    });
  };
  return (
    <form onSubmit={use} className={s.form}>
      <Head title="A password for your phone" mood="idle" onBack={onBack}>
        You type it on the phone once, so nobody else gets in. Here is a strong one; change it if you like.
      </Head>
      <div className={s.password}>
        <input ref={field} className={s.field} value={value} aria-label="Password for your phone" aria-invalid={Boolean(error)} autoComplete="new-password" autoCapitalize="off" spellCheck={false} maxLength={200} onChange={(e) => (setValue(e.target.value), setError(undefined))} />
        <IconButton icon="refresh" label="Another one" onClick={suggest} />
      </div>
      <p className={cx(s.quiet, error && s.bad)} role={error ? 'alert' : undefined}>
        {error ?? 'Keep it in your password manager. Beluga can’t show it again later.'}
      </p>
      <div className={s.foot}>
        <Button type="submit" variant="primary" disabled={busy || !value}>
          Use This and Continue
        </Button>
      </div>
    </form>
  );
}

const MOODS: Readonly<Record<PhoneView['at'], Mood>> = { way: 'working', ready: 'idle', password: 'idle', in: 'idle', done: 'happy' };
const TITLES: Readonly<Record<PhoneView['at'], string>> = { way: 'Getting ready for your phone', ready: 'Scan this with your phone', password: 'Now on your phone', in: 'Almost there', done: 'All set' };

function Following({ phone, chosen, onClose }: { readonly phone: PhoneView; readonly chosen: string | undefined; readonly onClose: () => void }) {
  const { client } = useBeluga();
  const { way } = useConnect();
  const api = client.api.web;
  const now = useClock(phone.at === 'way', 1000);
  const past = (at: PhoneView['at']): boolean => ORDER.indexOf(phone.at) > ORDER.indexOf(at);
  const line = (at: PhoneView['at'], text: string, note?: string): StepLine => ({ key: at, text, state: past(at) ? 'done' : phone.at === at ? 'now' : 'later', ...(phone.at === at ? { note } : {}) });
  const lines: StepLine[] = [
    // Open: its steps are one line, and the code has the room. At the start page nothing had to open.
    ...(phone.at === 'way' ? wayLines(way, now) : phone.via === 'page' ? [] : [{ key: 'way', text: 'A secure way in is open', state: 'done' as const }]),
    line('ready', 'Scan the code with your phone'),
    line('password', 'Type the password on the phone'),
    ...(!phone.os || hasHome(phone.os) ? [line('in', 'Add Beluga to its Home Screen', 'The phone shows how.')] : []),
  ];
  const done = phone.at === 'done';
  return (
    <>
      <Head title={TITLES[phone.at]} mood={MOODS[phone.at]}>
        {phone.at === 'way' ? 'Beluga does this by itself. You can close this and come back.' : phoneWords(phone)}
      </Head>
      {done ? null : <StepList lines={lines} label="Connecting a phone" />}
      {way?.trouble && phone.at === 'way' ? <Trouble trouble={way.trouble} now={now} onNow={() => void api['connect.again']()} /> : null}
      {phone.at === 'ready' ? <Code link={phone.link} /> : null}
      {phone.at === 'password' && chosen ? (
        <div className={s.recall}>
          <span className={s.quiet}>Your password</span>
          <span className={s.recalled}>{chosen}</span>
        </div>
      ) : null}
      <div className={s.foot}>
        {done ? (
          <>
            <Button variant="quiet" onClick={() => void api['connect.again']()}>
              Connect Another
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        ) : (
          <>
            {phone.direct ? <span className={s.quiet}>It talks straight to this computer.</span> : null}
            <Button variant="quiet" onClick={() => void api['connect.stop']().then(onClose)}>
              {phone.at === 'in' ? 'Skip This' : 'Stop'}
            </Button>
          </>
        )}
      </div>
    </>
  );
}
const ORDER: readonly PhoneView['at'][] = ['way', 'ready', 'password', 'in', 'done'];

/** The code: a new link comes by itself before the one it holds runs out (`link` counts them). */
function Code({ link }: { readonly link: number }) {
  const { client } = useBeluga();
  const [url, setUrl] = useState<string>();
  const [copied, copy, failed] = useCopied();
  useEffect(() => {
    let gone = false;
    void client.api.web['connect.link']().then((l) => (gone ? undefined : setUrl(l?.url)), () => undefined);
    return () => void (gone = true);
  }, [client, link]);
  return (
    <div className={s.code}>
      <div className={s.qr}>{url ? <QrCode text={url} size={196} label="Scan to open Beluga on your phone" /> : <span className={s.qrWait} />}</div>
      <button type="button" className={s.copy} disabled={!url} onClick={() => url && copy(url)}>
        <Icon name={copied ? 'check' : 'copy'} size={13} />
        {copied ? 'Copied' : failed ? 'It didn’t copy. Try again' : 'Copy the link instead'}
      </button>
    </div>
  );
}
