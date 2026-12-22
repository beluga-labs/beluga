import type { Workspace } from '@beluga/workspaces/types.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useOwnerWhy } from '../factory/item/use-factory-item.js';
import { useMachine } from '../lib/beluga.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import { useContinueOn } from '../machines/continue-on.js';
import { HERE, runsOnName } from '../machines/runs-on-model.js';
import { usePlaceMachines } from '../machines/places.js';
import type { SwitchControl } from '../machines/switch-on-send.js';
import { PlaceMark, RunsOnLabel } from './RunsOn.js';
import { RunsOnSwitch } from './RunsOnSwitch.js';
import s from './composer.module.css';
import r from './runs-on.module.css';

interface Props {
  readonly ws: Workspace | undefined;
  /** A started worktree's own picker: it moves with your next message. */
  readonly switching: SwitchControl | undefined;
  /** Its agent is at work now: a move waits for its turn to end. */
  readonly busy: boolean;
}

/**
 * Where a chat that is there already runs, in its box (BLG-1694): a menu of the places it can
 * continue on, the same as Continue On ▸ in the toolbar's •••. Someone else's chat on a factory
 * shows only where it runs, and why it stays there.
 */
export function PlaceChip({ ws, switching, busy }: Props) {
  const machine = useMachine();
  const machines = usePlaceMachines();
  const { why } = useOwnerWhy('move');
  const move = useContinueOn(ws, { busy });
  if (why) return <RunsOnLabel inBox tip={why} />;
  if (switching) return <RunsOnSwitch control={switching} busy={busy} />;
  if (!move) return <RunsOnLabel inBox />;
  if (move.disabled) return <RunsOnLabel inBox {...(move.hint ? { tip: move.hint } : {})} />;
  const at = machine ?? HERE;
  const name = machine ? runsOnName(machine, machines, upFirst(thisComputer())) : upFirst(thisComputer());
  return (
    <ActionsDropdown
      align="start"
      items={[
        { label: name, hint: 'Where it runs now', mark: <PlaceMark value={at} machines={machines} size={13} />, checked: true, onSelect: () => undefined },
        ...(move.submenu ?? []).map((row, i) => (i === 0 ? { ...row, separate: true } : row)),
      ]}
    >
      <button type="button" className={cx(s.chip, r.chip)} aria-label={`Runs on ${name}. Continue on another place`} title="Continue this chat on another place" data-runs-on={at}>
        <PlaceMark value={at} machines={machines} />
        <span className={s.chipLabel}>{name}</span>
        <Icon name="chevronDown" size={9} />
      </button>
    </ActionsDropdown>
  );
}
