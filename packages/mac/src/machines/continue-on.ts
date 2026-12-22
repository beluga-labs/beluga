import { type ContinueOnInput, continueOn } from '@beluga/machines/move.js';
import { MoveAsk } from '@beluga/machines/move-plan.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { errorWords } from '@beluga/shared/step-failure.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { type MoveTarget, openMoved, useMoveTargets } from './move-targets.js';
import { continueOnInput, continueRows, factoryOf } from './move-targets-model.js';
import { noteStarted } from './started.js';
import { placeMark } from './MachineMark.js';
import { upFirst } from '../lib/os-words.js';
import { useOwnerWhy } from '../factory/item/use-factory-item.js';
import { useFactories } from '../factory/join/factories.js';
import { keepPick, readPick } from '../factory/item/runs-with-pick.js';

/**
 * Continue On ▸ in a worktree's ••• (BLG-808): your other computers (This Mac from a computer's
 * page). Its branch, its changes not committed (as they are, BLG-1413), its scratch folder and its
 * conversation go there, its .env is asked about as for any new worktree, and the old one is
 * archived once the new one is there; while its agent works, it waits for the turn. A chat with no
 * worktree goes the same way (BLG-1694). The composer's place chip has the same menu for a chat
 * (chat/PlaceChip.tsx); a worktree's moves with your next message (switch-on-send.ts).
 * `busy`: its agent is known to be at work, so a pick waits for its turn without asking.
 */
export function useContinueOn(ws: Workspace | undefined, { busy = false }: { readonly busy?: boolean } = {}): ActionItem | undefined {
  const { home } = useBeluga();
  const where = useMoveTargets();
  // On a factory: only its owner, whom they let in, or an admin moves it away (BLG-1572), shown disabled with why.
  const moveRule = useOwnerWhy('move');
  const factories = useFactories();
  // A worktree or a chat, anywhere. A thread's chat goes with the chat that started it.
  // A pending changes or Straight to P task has no branch of its own: its pending files go along as a shelve (docs/plastic.md › Sharing).
  const movable = ws?.kind === 'worktree' ? Boolean(ws.branch || (ws.plasticTask && ws.base)) : ws?.kind === 'chat' && !ws.thread;
  if (!ws || where.none || !movable || ws.archived) return undefined;
  const name = ws.name;
  const goes = ws.kind === 'worktree' ? 'its branch, changes and conversation' : 'its conversation and files';

  const go = async (target: MoveTarget, opts: { readonly wait?: boolean; readonly commit?: boolean; readonly arrive?: ContinueOnInput['arrive'] }): Promise<void> => {
    toast(home, opts.wait ? `${name} continues on ${target.place.name} once its agent’s turn ends` : `Continuing ${name} on ${target.place.name}…`, 'info');
    try {
      const to = await where.clientFor(target);
      const made = await continueOn({
        ...continueOnInput(where, target, to, ws.id, (project) => where.projectOn(target, to, project, () => undefined), opts),
        hereAs: await where.hereAs(),
        ...(opts.commit ? { commit: true } : {}),
      });
      if (target.machine) noteStarted(target.machine.id, `ws:${made}`);
      toast(home, `${name} continues on ${target.place.name}, with ${goes}`, 'success');
      const page = { kind: 'workspace' as const, id: made, tab: 'chat' as const };
      openMoved(home, target.machine?.id, page);
    } catch (err) {
      if (err instanceof MoveAsk) {
        if (err.kind === 'checkin') openSheet({ kind: 'confirm', title: `Check in and continue on ${target.place.name}?`, message: err.message, confirm: 'Check In and Continue', run: () => void go(target, { ...opts, commit: true }) });
        else openSheet({ kind: 'confirm', title: `Continue on ${target.place.name} once its turn ends?`, message: `Its agent is at work. It continues there as soon as this turn ends.`, confirm: 'Continue Then', run: () => void go(target, { ...opts, wait: true }) });
        return;
      }
      // The Mac draws no toasts, so a failure opens the step-failed alert. Not attemptStep: this can wait a whole turn, and the worktree isn't busy meanwhile.
      openSheet({ kind: 'step_failed', wsId: ws.id, step: 'continue_on', label: `Continue on ${target.place.name}`, error: `${errorWords(err)}. It stays here as it was.` });
    }
  };

  const wait = busy ? { wait: true } : {};
  const later: { readonly hint?: string } = busy ? { hint: 'After this turn' } : {};

  return {
    label: 'Continue On',
    hint: moveRule.why ?? (where.targets.length ? `${upFirst(goes)} go along` : 'None of your other places is online now'),
    separate: true,
    disabled: !where.targets.length || Boolean(moveRule.why),
    submenu: continueRows(where.targets, factories, readPick).map((row): ActionItem => {
      const mark = placeMark(row.target.machine);
      if (!row.choices || !row.access) return { label: row.label, mark, ...later, onSelect: () => void go(row.target, wait) };
      const access = row.access;
      const factory = factoryOf(row.target, factories);
      // Step 3 (docs/factory.md): what it runs with there; the pick is kept as your default on that factory.
      return {
        label: row.label,
        mark,
        ...(row.hint || busy ? { hint: [later.hint, row.hint].filter(Boolean).join('. ') } : {}),
        submenu: row.choices.map((c) => ({
          label: c.label,
          ...(c.why ? { hint: c.why, disabled: true } : {}),
          checked: c.picked,
          onSelect: () => {
            if (factory) keepPick(factory.id, c.key);
            void go(row.target, { ...wait, arrive: { access, runsWith: c.runsWith } });
          },
        })),
        onSelect: () => undefined,
      };
    }),
    onSelect: () => undefined,
  };
}
