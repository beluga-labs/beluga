import { type ContinueOnInput, continueOn } from '@beluga/machines/move.js';
import { MoveAsk } from '@beluga/machines/move-plan.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { useActions } from '../lib/actions.js';
import { openSheet } from '../lib/sheets.js';
import { type MoveTarget, useMoveTargets } from './move-targets.js';
import { onMachine } from './pane-model.js';
import { noteStarted } from './started.js';
import { placeMark } from './MachineMark.js';
import { useOwnerWhy } from '../factory/item/use-factory-item.js';
import { currentFactories } from '../factory/join/factories.js';
import { runsWithFor } from '../factory/item/runs-with-pick.js';

/**
 * Continue On ▸ in a worktree's ••• (BLG-808): your other computers (This Mac from a computer's
 * page). Its branch, its changes not committed (as they are, BLG-1413), its scratch folder and its
 * conversation go there, its .env is asked about as for any new worktree, and the old one is
 * archived once the new one is there; while its agent works, it waits for the turn. The composer's
 * Runs on chip does the same with your next message (switch-on-send.ts).
 */
/** Going to a factory: Open or Private there, and your Runs With pick for it (none for your own computers). */
function arriveOn(target: MoveTarget, access: 'open' | 'private'): ContinueOnInput['arrive'] {
  const factory = target.machine ? currentFactories().find((f) => f.id.startsWith(target.machine!.id)) : undefined;
  if (!factory) return undefined;
  const runsWith = runsWithFor(factory);
  return { access, ...(runsWith ? { runsWith } : {}) };
}

export function useContinueOn(ws: Workspace | undefined): ActionItem | undefined {
  const { home } = useBeluga();
  const actions = useActions();
  const where = useMoveTargets();
  // On a factory: only its owner, whom they let in, or an admin moves it away (BLG-1572), shown disabled with why.
  const moveRule = useOwnerWhy('move');
  // A worktree anywhere; on a factory a chat too (BLG-1616 moves a chat, BLG-1617 brings it here).
  const movable = ws?.kind === 'worktree' ? Boolean(ws.branch) : ws?.kind === 'chat' && moveRule.onFactory;
  if (!ws || where.none || !movable || ws.archived) return undefined;
  const name = ws.name;

  const go = async (target: MoveTarget, opts: { readonly wait?: boolean; readonly arrive?: ContinueOnInput['arrive'] }): Promise<void> => {
    toast(home, `Continuing ${name} on ${target.place.name}…`, 'info');
    try {
      const to = await where.clientFor(target);
      const made = await continueOn({
        from: where.fromClient,
        to,
        workspaceId: ws.id,
        fromPlace: where.from,
        toPlace: target.place,
        projectThere: (project) => where.projectOn(target, to, project, () => undefined),
        ...(opts.wait ? { wait: true } : {}),
        ...(opts.arrive ? { arrive: opts.arrive } : {}),
      });
      if (target.machine) noteStarted(target.machine.id, `ws:${made}`);
      toast(home, `${name} continues on ${target.place.name}, with its branch, changes and conversation`, 'success');
      const page = { kind: 'workspace' as const, id: made, tab: 'chat' as const };
      actions.run({ type: 'view', view: target.machine ? onMachine(target.machine.id, page) : page });
    } catch (err) {
      if (err instanceof MoveAsk) {
        openSheet({ kind: 'confirm', title: `Continue on ${target.place.name} once its turn ends?`, message: `Its agent is at work. It continues there as soon as this turn ends.`, confirm: 'Continue Then', run: () => void go(target, { ...opts, wait: true }) });
        return;
      }
      toast(home, `Couldn’t continue ${name} on ${target.place.name}: ${err instanceof Error ? err.message : String(err)}. It stays here as it was.`, 'error');
    }
  };

  return {
    label: 'Continue On',
    hint: moveRule.why ?? 'Its branch, changes and conversation go along',
    separate: true,
    disabled: !where.targets.length || Boolean(moveRule.why),
    submenu: where.targets.flatMap((t) => {
      const plain = { label: t.place.name, mark: placeMark(t.machine), onSelect: () => void go(t, { arrive: arriveOn(t, 'open') }) };
      // To a factory (BLG-1536): Open to the team, or Private (only you and whom you let in).
      const factory = t.machine ? currentFactories().find((f) => f.id.startsWith(t.machine!.id)) : undefined;
      return factory ? [{ ...plain, hint: `Open: everyone on ${factory.name} sees it and can work on it` }, { label: `${t.place.name}, Private`, mark: placeMark(t.machine), hint: 'Only you, and whom you let in, see it there', onSelect: () => void go(t, { arrive: arriveOn(t, 'private') }) }] : [plain];
    }),
    onSelect: () => undefined,
  };
}
