import type { FactoryView } from '@beluga/shared/factory.js';
import { Button } from '../../components/ui.js';
import { Group, Row } from '../../dialogs/settings-controls.js';
import { useActions } from '../../lib/actions.js';
import { useBeluga } from '../../lib/beluga.js';
import { onMachine } from '../../machines/pane-model.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';
import { factoryWork } from './page-model.js';

/**
 * The factory page's Files (BLG-1664): your items' folders, items shared with you, and the factory's
 * project folders, through the factory's own Files. The factory checks every path (factory/file-access.ts):
 * this list is only where to start, never what decides.
 */
export function FilesGroup({ factory }: { readonly factory: FactoryView }) {
  const actions = useActions();
  const { ui } = useBeluga();
  const machine = factoryMachineId(factory);
  const go = (view: Parameters<typeof onMachine>[1]): void => {
    ui.patch({ settings: undefined });
    actions.run({ type: 'view', view: onMachine(machine, view) });
  };
  // Yours, and others' you may work on (Open, or let in): their folders are yours to look in too.
  const items = factoryWork(factory).filter((r) => r.mine || !r.watchOnly);
  return (
    <Group title="Files">
      <div data-factory-files>
        <Row label="Its Projects" detail={`The project folders on ${factory.name}, and the items you may see. Nothing else of its disk.`}>
          <Button icon="folder" onClick={() => go({ kind: 'files' })} disabled={!factory.online}>
            Browse Files
          </Button>
        </Row>
      </div>
      {items.slice(0, 8).map((r) => (
        <div key={r.id} data-factory-item-files={r.id}>
          <Row label={r.title} detail={r.mine ? 'Yours' : `Shared by ${r.by}`} name>
            <Button variant="quiet" icon="folder" onClick={() => go({ kind: 'workspace', id: r.id, tab: 'files' })} disabled={!factory.online}>
              Files
            </Button>
          </Row>
        </div>
      ))}
    </Group>
  );
}
