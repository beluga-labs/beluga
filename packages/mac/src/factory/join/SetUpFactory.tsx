import { useEffect, useState } from 'react';
import { INSTALL_LINE } from '@beluga/shared/install-line.js';
import { Button } from '../../components/ui.js';
import { Select } from '../../dialogs/settings-controls.js';
import { useBeluga } from '../../lib/beluga.js';
import { copyText } from '../../lib/copy.js';
import c from '../../machines/machines.module.css';
import f from './factory.module.css';

/**
 * Set Up a Factory (BLG-1527), behind Add a Computer › •••: two lines to run on the computer the team
 * will share (install Beluga, then `beluga factory setup`), each with Copy. With one of your ssh hosts
 * picked, the one line that does both over ssh from this Mac's Terminal.
 */

export const FACTORY_SETUP_LINE = 'beluga factory setup';

/** Both steps over ssh, from a Terminal here (the install script links beluga into ~/.local/bin). */
export const overSsh = (host: string): string => `ssh -t ${host} '${INSTALL_LINE} && PATH="$HOME/.local/bin:$PATH" ${FACTORY_SETUP_LINE}'`;

function CopyLine({ line, label }: { readonly line: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = (): void =>
    void copyText(line).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <div className={f.line}>
      <code className={f.code} aria-label={label}>
        {line}
      </code>
      <Button size="small" icon="copy" onClick={copy}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

export function SetUpFactory({ onBack }: { readonly onBack: () => void }) {
  const { home: client } = useBeluga();
  const [hosts, setHosts] = useState<readonly string[]>([]);
  const [host, setHost] = useState('');

  useEffect(() => void client.call('machines.ssh.hosts').then((h) => setHosts(h as string[]), () => setHosts([])), [client]);

  return (
    <div className={c.add}>
      <div className={c.addTitle}>Set up a factory</div>
      <div className={c.joinHint}>An always-on computer your team works on together: a Linux server, a Mac mini, any computer that runs Beluga. Run these there, in order.</div>
      <ol className={c.howTo}>
        <li>
          Install Beluga there.
          <CopyLine line={INSTALL_LINE} label="Install Beluga" />
        </li>
        <li>
          Make it a factory. It prints a link and a code: send them to your team.
          <CopyLine line={FACTORY_SETUP_LINE} label="Make it a factory" />
        </li>
      </ol>
      {hosts.length ? (
        <>
          <div className={c.addRow}>
            <span className={c.grow}>Or both at once over SSH, from Terminal here:</span>
            <Select label="A host from your ssh config" value={host} placeholder="Your hosts" onChange={setHost} options={hosts.map((h) => ({ value: h, label: h }))} />
          </div>
          {host ? <CopyLine line={overSsh(host)} label={`Set up ${host} over SSH`} /> : null}
        </>
      ) : null}
      <div className={c.addRow}>
        <span className={c.grow} />
        <Button variant="quiet" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}
