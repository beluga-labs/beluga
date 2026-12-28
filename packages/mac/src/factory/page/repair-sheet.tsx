import { useEffect, useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Button, cx } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { Xterm } from '../../views/Xterm.js';
import s from '../../dialogs/settings.module.css';
import p from './page.module.css';

/**
 * Repair <factory> Over SSH, for its admins, while it doesn't answer (machines/factory-repair.ts):
 * who to sign in as, then one ssh command in a terminal right here, so a password is typed to ssh or
 * sudo and never to Beluga. The sheet says how it ended, and when the factory is back.
 */

const HOST = /^[A-Za-z0-9_][A-Za-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');

/** `what`: repair its Beluga, or install the Chrome for each person where that asks for a password. */
export function RepairSheet({ factory, close, what = 'repair' }: { readonly factory: FactoryView; readonly close: () => void; readonly what?: 'repair' | 'chrome' }) {
  const chrome = what === 'chrome';
  const { home: client } = useBeluga();
  const [host, setHost] = useState('');
  // Each try is a terminal of its own.
  const [tries, setTries] = useState(0);
  const [said, setSaid] = useState<string>();
  const key = `${what}:${factory.id.slice(0, 16)}`;
  const exit = useApp((st) => (key in st.termExits ? { code: st.termExits[key] } : undefined), (a, b) => a?.code === b?.code && Boolean(a) === Boolean(b));

  useEffect(() => {
    void client.call('factory.repair', factory.id).then(
      (r) => setHost((typed) => typed || (r as { host: string }).host),
      () => undefined,
    );
    return () => void client.call('terminals.close', key).catch(() => undefined);
  }, [client, factory.id, key]);

  const ok = HOST.test(host.trim());
  const running = tries > 0 && !exit && !said;
  const repair = (): void => {
    if (!ok || running) return;
    setSaid(undefined);
    void client.call('terminals.close', key).catch(() => undefined).then(() => setTries((n) => n + 1));
  };
  const line = chrome
    ? (said ?? (!tries ? undefined : !exit ? 'If it asks for a password, type it in the terminal. Beluga doesn’t keep it.' : exit.code === 0 ? 'Chrome is installed. Everyone can set up their own now.' : 'It isn’t installed yet. The terminal says why.'))
    : factory.online
    ? `${factory.name} is back online.`
    : (said ?? (!exit ? (tries ? 'If it asks for a password, type it in the terminal. Beluga doesn’t keep it.' : undefined) : exit.code === 0 ? `Beluga runs on ${factory.name} again. Connecting to it…` : `${factory.name} isn’t repaired yet. The terminal says why.`));

  return (
    <Sheet
      title={chrome ? `Install Chrome on ${factory.name}` : `Repair ${factory.name} Over SSH`}
      subtitle={chrome ? `${factory.name} asks for its administrator’s password. It installs Google Chrome, a screen that needs no monitor, and the Claude extension.` : 'Starts Beluga there again, and puts the version from before back if an update broke off. Chats, people and settings there stay.'}
      icon="terminal"
      close={close}
      wide
      onReturn={repair}
      footer={
        <>
          <span />
          {(chrome ? exit?.code === 0 : factory.online) ? (
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          ) : (
            <Button variant="primary" disabled={!ok || running || exit?.code === 0} onClick={repair}>
              {running ? (chrome ? 'Installing…' : 'Repairing…') : tries && exit?.code !== 0 ? 'Try Again' : chrome ? 'Install' : 'Repair'}
            </Button>
          )}
        </>
      }
    >
      <div className={p.stack} data-factory-repair>
        <label className={p.stack}>
          <span>Sign in to {factory.name} as</span>
          <input
            className={cx(s.text, p.repairHost)}
            aria-label="SSH sign-in"
            placeholder="admin@build-box"
            value={host}
            spellCheck={false}
            autoCapitalize="off"
            disabled={running}
            onChange={(e) => setHost(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') repair();
            }}
          />
          <span className={p.dim}>{chrome ? 'An account there that may use sudo.' : 'An account there that may use sudo, or the one Beluga runs as.'}</span>
        </label>
        {tries ? (
          <div className={p.repairTerm}>
            <Xterm key={tries} termKey={key} start={(size) => client.call('factory.repair', factory.id, { host: host.trim(), size, ...(chrome ? { what: 'chrome' as const } : {}) }).catch((err: unknown) => setSaid(words(err)))} {...(exit ? { readOnly: 'It ended' } : {})} />
          </div>
        ) : null}
        {line ? (
          <span role="status" data-repair-state={factory.online ? 'online' : exit ? 'ended' : 'running'}>
            {line}
          </span>
        ) : null}
      </div>
    </Sheet>
  );
}
