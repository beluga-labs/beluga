import { useEffect, useRef, useState } from 'react';
import type { ComputerPairingEnd, ComputerPairingInfo } from '@beluga/machines/join.js';
import { FormSheet } from '../components/FormSheet.js';
import { Button } from '../components/ui.js';
import { useBeluga } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import c from './machines.module.css';

/**
 * The welcome's I Already Use Beluga (BLG-1398), on the new device: no file, no passphrase. It opens a
 * pairing that your other devices on this network find by themselves (and that takes the code typed in
 * Add a Computer, anywhere). When one finds it, this shows who and the four pictures; Allow here and
 * Join there add it to your devices.
 */

interface PairStatus {
  readonly open?: ComputerPairingInfo;
  readonly last?: ComputerPairingEnd;
}

const POLL_MS = 1_000;
const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');

export function JoinYourDevices({ onJoined, onAccountFile, onClose }: { readonly onJoined: (by: string) => void; readonly onAccountFile: () => void; readonly onClose: () => void }) {
  const { client } = useBeluga();
  const [status, setStatus] = useState<PairStatus>({});
  const [problem, setProblem] = useState<string>();
  const done = useRef(false);

  const open = (): void => {
    setProblem(undefined);
    void client.call('machines.pair.start', { nearby: true }).then(
      (info) => setStatus({ open: info as ComputerPairingInfo }),
      (err: unknown) => setProblem(words(err)),
    );
  };

  useEffect(() => {
    open();
    const timer = setInterval(() => {
      void client.call('machines.pair.status').then((st) => {
        const next = st as PairStatus;
        if (done.current) return;
        if (next.last?.kind === 'joined') {
          done.current = true;
          onJoined(next.last.app);
          return;
        }
        // Ran out, or the other device said no: open a fresh one, so this screen keeps working.
        if (!next.open && (next.last?.kind === 'expired' || next.last?.kind === 'declined')) open();
        setStatus(next);
      }, () => undefined);
    }, POLL_MS);
    return () => {
      clearInterval(timer);
      if (!done.current) void client.call('machines.pair.cancel').catch(() => undefined);
    };
    // Opens once, for as long as the sheet shows.
  }, [client]);

  const pairing = status.open;
  const waiting = pairing?.waiting;

  if (waiting && !pairing.allowed) {
    // The poll opens a fresh pairing once this one has closed.
    const notMe = (): void => void client.call('machines.pair.decline').catch((err: unknown) => setProblem(words(err)));
    return (
      <FormSheet
        title={`Add ${thisComputer()} to Your Devices?`}
        icon="link"
        intro={`“${waiting.name}” wants to add ${thisComputer()} to your devices. Allow it only if ${waiting.name} shows these four pictures.`}
        submitLabel="Allow"
        cancelLabel="Not Me"
        onSubmit={async () => {
          await client.call('machines.pair.allow');
        }}
        onCancel={notMe}
      >
        <div className={c.pictures} aria-label={`Fingerprint ${waiting.fingerprint}`}>
          {waiting.fingerprint}
        </div>
      </FormSheet>
    );
  }

  const intro = waiting ? `Allowed. Waiting for you to press Join on ${waiting.name}…` : 'Open Beluga on your other Mac or PC. If it is on the same Wi-Fi, it offers to add this one by itself.';
  return (
    <FormSheet
      title="Add to Your Devices"
      icon="link"
      intro={intro}
      submitLabel="Allow"
      hideSubmit
      cancelLabel="Cancel"
      onSubmit={() => undefined}
      onCancel={onClose}
      footer={
        <Button variant="quiet" icon="key" onClick={onAccountFile}>
          Use an Account File
        </Button>
      }
    >
      {waiting ? null : problem ? (
        <div className={c.joinHint} role="alert">
          {problem}
        </div>
      ) : pairing ? (
        <>
          <div className={c.joinCode} aria-label="Pairing code">
            {pairing.code}
          </div>
          <div className={c.joinHint}>
            {!pairing.codeReady
              ? 'Getting the code ready…'
              : 'Not on the same Wi-Fi? On your other device, open Settings › Your Computers › Add a Computer… › Link or Code, and type this code.'}
          </div>
        </>
      ) : (
        <div className={c.joinHint}>Getting ready…</div>
      )}
    </FormSheet>
  );
}
