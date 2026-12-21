import { type KeyboardEvent, useState } from 'react';
import { type FactoryView, joinTailnet, joinTailnetLine, normalizeJoin } from '@beluga/shared/factory.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { useBeluga } from '../../lib/beluga.js';
import { AvatarStack } from '../../network/Avatars.js';
import { FactoryAccounts } from '../page/accounts.js';
import { refreshFactories, useFactories } from './factories.js';
import { factoryLine, roleWord } from './factory-words.js';
import { closeFactoryJoin, useFactoryJoin } from './join-sheet.js';
import s from '../../dialogs/settings.module.css';
import c from '../../machines/machines.module.css';
import f from './factory.module.css';

/**
 * Join a Factory (BLG-1527): paste the link or type the code a teammate sent, Join, and then Sign In
 * There: work you start on the factory runs with your own Claude, Codex or OpenCode sign-in there.
 * Drawn as a sheet (a link, an invite card) and inside Settings › Your Computers › Add a Computer.
 */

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
  const joined = useFactories().find((x) => x.id === joinedId);

  const join = (): void => {
    const what = normalizeJoin(typed);
    if (!what) return setSaid('That isn’t a factory link or code. A code is 12 letters and digits, like BUIL-DBOX-2468.');
    setBusy(true);
    setSaid(undefined);
    void client.call('factory.join', 'link' in what ? what.link : what.code).then(
      async (answer) => {
        const a = answer as JoinAnswer;
        if (!a.ok) {
          setBusy(false);
          return setSaid(a.error);
        }
        await refreshFactories(client);
        setJoinedId(a.factory.id);
        setBusy(false);
      },
      (err: unknown) => {
        setBusy(false);
        setSaid(words(err));
      },
    );
  };
  const enter = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' && typed.trim()) join();
  };

  if (joined) return <SignInThere factory={joined} onDone={onDone} />;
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

/** Joined: who's there, and your own sign-ins on the factory. */
function SignInThere({ factory, onDone }: { readonly factory: FactoryView; readonly onDone: () => void }) {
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
      <div className={c.addTitle}>Sign In There</div>
      <div className={c.joinHint}>Work you start on {factory.name} runs with your own sign-in there. Its own subscription or a local model can run it too.</div>
      <SignInRows factory={factory} />
      <div className={c.addRow}>
        <span className={c.grow} />
        <Button variant="primary" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

/** Your own sign-ins on a factory (joining it): one row per agent, signed in or with Sign In…. */
export function SignInRows({ factory }: { readonly factory: FactoryView }) {
  return <FactoryAccounts factory={factory} only="mine" />;
}
