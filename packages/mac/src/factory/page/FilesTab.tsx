import type { FactoryView } from '@beluga/shared/factory.js';
import { Button } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { useBeluga } from '../../lib/beluga.js';
import { useMachines } from '../../machines/use-machines.js';
import p from './page.module.css';

/**
 * The factory's files (BLG-1528): its folders, drawn by the computer's own Files page (a computer's
 * views come from that computer's client, machines/MachinePane.tsx). The factory is that computer:
 * its id starts with the computer's.
 */
export function FilesTab({ factory }: { readonly factory: FactoryView }) {
  const { home } = useBeluga();
  const actions = useActions();
  const machine = useMachines(home).find((m) => factory.id.startsWith(m.id));
  return (
    <div className={p.list}>
      <div className={p.row}>
        <span className={p.rowText}>
          <span className={p.rowTitle}>{factory.name}’s files</span>
          <span className={p.dim}>{machine ? 'Its projects and shared folders, as on its own screen. Private items stay hidden.' : `They show once ${factory.name} is reachable from here.`}</span>
        </span>
        <Button variant="primary" icon="folder" disabled={!machine} onClick={() => machine && actions.run({ type: 'view', view: { kind: 'machine', machine: machine.id, view: { kind: 'files' } } })}>
          Open Files
        </Button>
      </div>
    </div>
  );
}
