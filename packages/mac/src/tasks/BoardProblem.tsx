import { RemoteList } from '../machines/RemoteList.js';
import { type BoardThere, type Tagged, whereLine } from '../machines/remote-work.js';
import { useMachineView } from '../machines/use-machines.js';
import { Button, Empty, EmptyActions } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useBeluga, useMachine } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import type { BoardPage } from './board-page.js';
import { useTaskActions } from './use-tasks.js';
import t from './tasks.module.css';

/** The Tasks page when it has no board to show (BLG-1908): why, and what to do about it. */
export function BoardProblem({ page, elsewhere }: { page: Extract<BoardPage, { kind: 'broken' | 'gone' | 'elsewhere' }>; elsewhere: ReadonlyArray<Tagged<BoardThere>> }) {
  const actions = useActions();
  const { client } = useBeluga();
  const { act, openList } = useTaskActions();
  const there = <RemoteList title="Boards on your computers" rows={elsewhere.map((b) => ({ ...b, item: { id: b.item.id, title: b.item.name, ...(b.item.open ? { sub: `${b.item.open} open` } : {}), page: { kind: 'tasks' as const, projectId: b.item.id } } }))} />;
  const add = (
    <Button size="small" icon="plus" onClick={() => actions.run({ type: 'add_project' })}>
      Add a Project…
    </Button>
  );
  if (page.kind === 'broken') {
    return (
      <Empty
        icon="alert"
        title={`The ${page.name} board can’t open`}
        detail={`Beluga can’t read its folder, ${page.root}. Make sure the folder is still there and its disk is connected, then try again. Your tasks are kept. (${page.error})`}
        action={
          <Button size="small" variant="primary" onClick={() => void act(() => client.api.workspaces.refresh())}>
            Try Again
          </Button>
        }
      />
    );
  }
  return (
    <div className={t.problem}>
      {page.kind === 'gone' ? (
        <Empty
          icon="task"
          title="This board isn’t here"
          detail={`Its project isn’t in Beluga on ${thisComputer()}, or the board was deleted. Add the project again, or open another board.`}
          action={
            <EmptyActions>
              <Button size="small" variant="primary" onClick={() => openList()}>
                Open Another Board
              </Button>
              {add}
            </EmptyActions>
          }
        />
      ) : (
        <Empty icon="task" title="Your boards are on another computer" detail={`There is no project on ${thisComputer()} yet. Open a board where its project is, or add the project here too.`} action={add} />
      )}
      {there}
    </div>
  );
}

/** On another computer's board while that computer is offline: what you see is what it last had. */
export function BoardOffline() {
  const { home } = useBeluga();
  const id = useMachine();
  const machine = useMachineView(home, id ?? '');
  if (machine?.status !== 'offline') return null;
  return (
    <div className={t.foot} role="status">
      {`${whereLine({ machine, offline: true })}. This is the board as it was then. You can change it when ${machine.name} is back.`}
    </div>
  );
}
