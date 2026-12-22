import type { FactoryView } from '@beluga/shared/factory.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Group, Row } from '../../dialogs/settings-controls.js';
import { useActions } from '../../lib/actions.js';
import { toast, useBeluga } from '../../lib/beluga.js';
import { ensureMachine, machineClientOf } from '../../machines/pane-clients.js';
import { pickRunsOn } from '../../chat/RunsOn.js';
import { onMachine } from '../../machines/pane-model.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';
import { runnerLine } from './own-sign-out.js';
import { type WorkRow, factoryWork } from './page-model.js';

/**
 * The factory's page (BLG-1639), its read parts: Work (its chats and worktrees you may see, who made
 * each, Open/Claimed/Private and what runs now), Health and Models. Slots for Files and Desktop
 * (BLG-1664) and Accounts (the accounts milestone) sit between them in FactorySettings.
 */

const ACCESS_WORD = { open: 'Open', claimed: 'Claimed', private: 'Private' } as const;

/** Close Settings and go to a view (the page lives in Settings › Your Computers). */
function useLeaveTo(): (run: () => void) => void {
  const { ui } = useBeluga();
  return (run) => {
    ui.patch({ settings: undefined });
    run();
  };
}

/**
 * The page's one main action: a new chat on this factory. Runs on for chats outside a project is set
 * to it, and the chat starts with your default Runs With there (start-there.ts withRunsWith).
 */
export function NewChatOn({ factory }: { readonly factory: FactoryView }) {
  const actions = useActions();
  const leave = useLeaveTo();
  const start = (): void =>
    leave(() => {
      pickRunsOn(undefined, factoryMachineId(factory));
      actions.run({ type: 'new_chat', projectId: 'chats' });
    });
  return (
    <Button variant="primary" icon="plus" onClick={start} disabled={!factory.online} title={factory.online ? `A new chat on ${factory.name}` : `${factory.name} is offline`} data-factory-new-chat>
      New Chat
    </Button>
  );
}

const workLine = (r: WorkRow): string =>
  [r.kept, r.by === 'You' ? 'Yours' : `By ${r.by}`, r.project ?? 'Chats', ACCESS_WORD[r.access] + (r.watchOnly ? ' · you can watch' : ''), r.running].filter(Boolean).join(' · ');

export function WorkGroup({ factory }: { readonly factory: FactoryView }) {
  const actions = useActions();
  const { home, ui } = useBeluga();
  const leave = useLeaveTo();
  const rows = factoryWork(factory);
  const open = (r: WorkRow): void => leave(() => actions.run({ type: 'view', view: onMachine(factoryMachineId(factory), { kind: 'workspace', id: r.id, tab: 'chat' }) }));
  const running = rows.filter((r) => r.running).length;
  // A kept worktree (BLG-1669) removed for good on the factory: its folder, scratch and branch there.
  const remove = async (r: WorkRow): Promise<void> => {
    const id = factoryMachineId(factory);
    ensureMachine(id, home, ui.windowStore);
    const c = machineClientOf(id);
    if (!c) return toast(home, `${factory.name} isn’t reachable now`, 'warn');
    await c.call('workspaces.remove', r.id, { quiet: true }).then(
      () => toast(home, `Removed ${r.title} from ${factory.name}`, 'success'),
      (err: unknown) => toast(home, err instanceof Error ? err.message : String(err), 'error'),
    );
  };
  return (
    <Group title={running ? `Work · ${running} running` : 'Work'}>
      <Row label="Worktrees" detail={`Every worktree on ${factory.name} you may see: what is ready to clean up, and what is archived.`}>
        <Button variant="quiet" icon="branch" onClick={() => leave(() => actions.run({ type: 'view', view: onMachine(factoryMachineId(factory), { kind: 'worktrees' }) }))} disabled={!factory.online} data-factory-worktrees>
          Manage Worktrees…
        </Button>
      </Row>
      {rows.length ? (
        rows.map((r) => (
          <div key={r.id} data-factory-work={r.id} data-mine={r.mine || undefined}>
            <Row label={r.title} detail={workLine(r)} name>
              {r.kept && r.mine ? (
                <Button variant="quiet" icon="trash" onClick={() => void remove(r)} disabled={!factory.online} data-factory-remove-kept={r.id}>
                  Remove
                </Button>
              ) : null}
              <Button variant="quiet" icon={r.kind === 'chat' ? 'chat' : 'branch'} onClick={() => open(r)} disabled={!factory.online}>
                Open
              </Button>
            </Row>
          </div>
        ))
      ) : (
        <Row label="Nothing There Yet" detail={`Start a chat with New Chat, or pick ${factory.name} under Runs on.`} />
      )}
    </Group>
  );
}

const HEALTH_WORD = { ok: 'Well', warn: 'Needs a Look', bad: 'Not Well' } as const;

export function HealthGroup({ factory }: { readonly factory: FactoryView }) {
  const h = factory.health;
  return (
    <Group title="Health">
      <div data-factory-health={h?.level ?? 'unknown'}>
        <Row label={factory.online ? (h ? HEALTH_WORD[h.level] : 'Not Checked Yet') : 'Offline'} detail={factory.online ? (h?.line ?? 'It checks its disk, sign-ins and models every few minutes.') : `${factory.name} doesn’t answer now.`}>
          {!factory.online || h ? <Icon name={!factory.online || h?.level === 'bad' ? 'alert' : h?.level === 'warn' ? 'info' : 'check'} size={14} /> : null}
        </Row>
      </div>
    </Group>
  );
}

/** What work there can run with besides your own sign-in, for a member to read. Admins see the same in their Models group, with its controls. */
export function ModelsGroup({ factory }: { readonly factory: FactoryView }) {
  return (
    <Group title="Models">
      {factory.runners.length ? (
        factory.runners.map((r) => (
          <div key={r.id} data-factory-model={r.id}>
            <Row label={r.label} detail={runnerLine(r)} />
          </div>
        ))
      ) : (
        <Row label="Only Your Own Sign-In" detail={`${factory.name} has no sign-ins or local models of its own yet. Work there runs with each person’s own.`} />
      )}
    </Group>
  );
}
