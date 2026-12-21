import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { type FactoryAgent, type FactoryView, joinTailnet, joinTailnetLine, normalizeJoin } from '@beluga/shared/factory.js';
import { asBelugaLink } from '@beluga/shared/codes.js';
import { Alert } from '../../components/Alert.js';
import type { IconName } from '../../components/Icon.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { useBeluga } from '../../lib/beluga.js';
import { openExternal } from '../../lib/system.js';
import { AvatarStack } from '../../network/Avatars.js';
import { refreshFactories, useFactories } from './factories.js';
import { factoryLine, roleWord } from './factory-words.js';
import { closeFactoryJoin, useFactoryJoin } from './join-sheet.js';
import { APPROVAL_POLL_MS, usableThere, waitingFor } from './join-steps.js';
import { pickRunsOn } from '../../chat/RunsOn.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';
import { useActions } from '../../lib/actions.js';
import s from '../../dialogs/settings.module.css';
import c from '../../machines/machines.module.css';
import f from './factory.module.css';

/**
 * Join a Factory (BLG-1527): paste the link or type the code a teammate sent, Join, and then Sign In
 * There: work you start on the factory runs with your own Claude, Codex or OpenCode sign-in there.
 * Drawn as a sheet (a link, an invite card) and inside Settings › Your Computers › Add a Computer.
 */

const AGENT_ROWS: ReadonlyArray<{ readonly agent: FactoryAgent; readonly label: string; readonly icon: IconName }> = [
  { agent: 'claude', label: 'Claude', icon: 'claudeCode' },
  { agent: 'codex', label: 'Codex', icon: 'codex' },
  { agent: 'opencode', label: 'OpenCode', icon: 'opencode' },
];

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');

type JoinAnswer = { readonly ok: true; readonly factory: FactoryView } | { readonly ok: false; readonly error: string };

/** The sheet, while one is asked for (mounted once, beside the other sheets). */
export function FactoryJoinSheet() {
  const ask = useFactoryJoin();
  if (!ask) return null;
  return (
    <Sheet title="Join a Factory" subtitle="A computer your team works on together." icon="factory" close={closeFactoryJoin}>
      <JoinFactory {...(ask.accept ? { accept: ask.accept } : {})} onDone={closeFactoryJoin} />
    </Sheet>
  );
}

/** Paste or type, Join, then Sign In There. */
export function JoinFactory({ accept, onDone, onBack }: { readonly accept?: string; readonly onDone: () => void; readonly onBack?: () => void }) {
  const { home: client } = useBeluga();
  const [typed, setTyped] = useState(accept ?? '');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [joinedId, setJoinedId] = useState<string>();
  // The factory asks an admin first (BLG-1665): its name while the sheet waits, joining again by itself.
  const [waiting, setWaiting] = useState<string>();
  const joined = useFactories().find((x) => x.id === joinedId);

  const ask = (quiet: boolean): void => {
    // A Beluga Pre invite (beluga-pre://) is the same invite (BLG-1649).
    const what = normalizeJoin(asBelugaLink(typed));
    if (!what) return setSaid('That isn’t a factory link or code. A code is 12 letters and digits, like BUIL-DBOX-2468.');
    if (!quiet) setBusy(true);
    setSaid(undefined);
    void client.call('factory.join', 'link' in what ? what.link : what.code).then(
      async (answer) => {
        const a = answer as JoinAnswer;
        if (!a.ok) {
          setBusy(false);
          const wait = waitingFor(a.error);
          if (wait) return setWaiting(wait.name);
          setWaiting(undefined);
          return setSaid(a.error);
        }
        await refreshFactories(client);
        setWaiting(undefined);
        setJoinedId(a.factory.id);
        setBusy(false);
      },
      (err: unknown) => {
        setBusy(false);
        // While waiting, a try that fails (the network) is tried again on the next round.
        if (!quiet) setSaid(words(err));
      },
    );
  };
  const join = (): void => ask(false);
  // Waiting for an admin: ask again now and then, so the sheet goes on by itself once they let you in.
  const asking = useRef(ask);
  asking.current = ask;
  useEffect(() => {
    if (!waiting || joinedId) return undefined;
    const timer = setInterval(() => asking.current(true), APPROVAL_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, joinedId]);
  const enter = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' && typed.trim()) join();
  };

  if (joined) return <SignInThere factory={joined} onDone={onDone} />;
  if (waiting)
    return (
      <div className={c.add} data-join-waiting>
        <div className={c.addTitle}>Waiting for an admin of {waiting}</div>
        <div className={c.joinHint}>You asked to join. An admin there lets you in, and this goes on by itself then. You can close it: Join again with the same invite later.</div>
        <div className={c.addRow}>
          <span className={c.kind}>Asking again every few seconds…</span>
          <span className={c.grow} />
          <Button variant="quiet" onClick={onBack ?? onDone}>
            {onBack ? 'Back' : 'Close'}
          </Button>
        </div>
      </div>
    );
  return (
    <div className={c.add}>
      <div className={c.addTitle}>Join a factory</div>
      <div className={c.joinHint}>Paste the link a teammate sent, or type its code. You see the team’s chats, plans and queue there, and your work can run on it.</div>
      <div className={c.addRow}>
        <input
          className={`${s.text} ${c.codeInput}`}
          aria-label="The factory’s link or code"
          placeholder="beluga://factory#… or BUIL-DBOX-2468"
          value={typed}
          disabled={busy}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={enter}
          autoFocus
        />
      </div>
      {joinTailnet(typed) ? (
        <div className={c.joinHint} data-join-tailnet>
          {joinTailnetLine(joinTailnet(typed)!)}
        </div>
      ) : null}
      {said ? (
        <div className={c.joinHint} role="alert">
          {said}
        </div>
      ) : null}
      <div className={c.addRow}>
        <span className={c.grow} />
        <Button variant="quiet" onClick={onBack ?? onDone}>
          {onBack ? 'Back' : 'Cancel'}
        </Button>
        <Button variant="primary" disabled={busy || !typed.trim()} onClick={join}>
          {busy ? 'Joining…' : 'Join'}
        </Button>
      </div>
    </div>
  );
}

/** Joined: who's there, what you can use there and which account runs your work, your own sign-ins, then a first run. */
function SignInThere({ factory, onDone }: { readonly factory: FactoryView; readonly onDone: () => void }) {
  const actions = useActions();
  const { ui } = useBeluga();
  const there = usableThere(factory);
  // Start Something on it (BLG-1665): a new chat, with Runs on set to the factory.
  const start = (): void => {
    pickRunsOn(undefined, factoryMachineId(factory));
    pickRunsOn('chats', factoryMachineId(factory));
    onDone();
    // Opened from Settings (Add a Computer): the new chat is behind it, so Settings closes too.
    ui.patch({ settings: undefined });
    actions.run({ type: 'new_chat', projectId: 'chats' });
  };
  return (
    <div className={c.add}>
      <div className={f.joined}>
        <span className={f.mark}>
          <Icon name="factory" size={18} />
        </span>
        <span className={f.text}>
          <span className={f.name}>You’re in {factory.name}</span>
          <span className={c.kind}>
            {roleWord(factory.you.role)} · {factoryLine(factory)}
          </span>
        </span>
        <AvatarStack people={factory.members} size={22} />
      </div>
      <div className={c.addTitle}>What you can use there</div>
      <div className={c.joinHint} data-join-models>
        {there.models.length ? there.models.join(' · ') : `${factory.name} has no models of its own yet: your own sign-in runs your work there.`}
      </div>
      <div className={c.joinHint} data-join-account>
        {there.account}
      </div>
      <div className={c.addTitle}>Sign In There</div>
      <SignInRows factory={factory} />
      <div className={c.addRow}>
        <span className={c.grow} />
        <Button variant="quiet" onClick={onDone}>
          Done
        </Button>
        <Button variant="primary" disabled={!factory.online} onClick={start}>
          Start Something on {factory.name}
        </Button>
      </div>
    </div>
  );
}

/** Your sign-ins on a factory: Claude, Codex and OpenCode, each signed in or with Sign In…. */
export function SignInRows({ factory }: { readonly factory: FactoryView }) {
  return (
    <div className={f.signIns}>
      {AGENT_ROWS.map((row) => (
        <SignInRow key={row.agent} factory={factory} {...row} />
      ))}
    </div>
  );
}

/** One agent: signed in there (with Sign Out…), or Sign In… (a page opens; paste the code it gives). */
function SignInRow({ factory, agent, label, icon }: { readonly factory: FactoryView; readonly agent: FactoryAgent; readonly label: string; readonly icon: IconName }) {
  const { home: client } = useBeluga();
  const [pasting, setPasting] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [signingOut, setSigningOut] = useState(false);
  const signedIn = factory.you.signIns.includes(agent);

  const settle = (p: Promise<unknown>, after?: (v: unknown) => void): void => {
    setBusy(true);
    setSaid(undefined);
    void p.then(
      async (v) => {
        after?.(v);
        await refreshFactories(client);
        setBusy(false);
      },
      (err: unknown) => {
        setBusy(false);
        setSaid(words(err));
      },
    );
  };
  const start = (): void =>
    settle(client.call('factory.signIn.start', factory.id, agent), (v) => {
      const link = (v as { link?: unknown; url?: unknown } | undefined)?.link ?? (v as { url?: unknown } | undefined)?.url;
      if (typeof link === 'string') {
        void openExternal(link);
        setPasting(true);
      }
    });
  const paste = (): void =>
    settle(client.call('factory.signIn.paste', factory.id, agent, code.trim()), () => {
      setPasting(false);
      setCode('');
    });
  const signOut = (): void => {
    setSigningOut(false);
    settle(client.call('factory.signIn.remove', factory.id, agent));
  };

  return (
    <div className={f.signIn}>
      <div className={c.addRow}>
        <Icon name={icon} size={16} />
        <span className={c.grow}>{label}</span>
        {signedIn ? (
          <>
            <span className={c.kind}>Signed in there</span>
            <Button size="small" disabled={busy} onClick={() => setSigningOut(true)}>
              {busy ? 'Signing Out…' : 'Sign Out…'}
            </Button>
          </>
        ) : (
          <Button size="small" disabled={busy} onClick={start}>
            {busy && !pasting ? 'Opening…' : 'Sign In…'}
          </Button>
        )}
      </div>
      {pasting && !signedIn ? (
        <div className={c.addRow}>
          <input className={`${s.text} ${c.codeInput}`} aria-label={`The code ${label} gave`} placeholder="Paste the code the page gives" value={code} disabled={busy} onChange={(e) => setCode(e.target.value)} />
          <Button size="small" variant="primary" disabled={busy || !code.trim()} onClick={paste}>
            Sign In
          </Button>
        </div>
      ) : null}
      {said ? (
        <div className={c.joinHint} role="alert">
          {said}
        </div>
      ) : null}
      {signingOut ? (
        <Alert
          title={`Sign out of ${label} on ${factory.name}?`}
          message={`Your ${label} sign-in is deleted from ${factory.name}. Work there that runs with it waits until you sign in again or pick another account.`}
          tone="danger"
          confirm={{ label: 'Sign Out', destructive: true, onClick: signOut }}
          onCancel={() => setSigningOut(false)}
        />
      ) : null}
    </div>
  );
}
