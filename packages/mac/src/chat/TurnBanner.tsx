import { activityOf, findWorkspace } from '@beluga/ui/workspace-models.js';
import { Icon } from '../components/Icon.js';
import { Button, Tip } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import s from './ask.module.css';

const nth = (n: number): string => (n === 1 ? 'next' : `${n}${n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'} in line`);

/**
 * Above the message box of a task that takes turns in the main folder (BLG-1068): whether it has
 * the main folder now (on its own branch; Give It Back), or waits for it (who has it, its place in
 * line; Take It Now). What's written to a waiting task goes to its agent when it gets its turn.
 */
export function TurnBanner({ wsId }: { wsId: string }) {
  const api = useApi();
  const ws = useApp((st) => findWorkspace(st.projects, wsId));
  const holder = useApp((st) => st.projects.find((p) => p.id === ws?.projectId)?.workspaces.find((w) => w.turnAt === 'holding' && w.id !== wsId)?.name);
  const working = useApp((st) => activityOf(st.log, `ws:${wsId}`).running);
  if (!ws?.turn || ws.turnAt === undefined) return null;
  const holding = ws.turnAt === 'holding';
  return (
    <div className={s.wrap}>
      <div className={s.banner} role="note" aria-label={holding ? 'Has the main folder' : 'Waiting for the main folder'}>
        <Icon name={holding ? 'folder' : 'clock'} size={13} className={s.icon} />
        <span className={s.text}>
          {holding ? (
            <>
              <span className={s.lead}>It has the main folder</span> — on its own branch, {ws.turn.branch}. Your own work there is put aside and comes back when it gives the folder back.
            </>
          ) : (
            <>
              <span className={s.lead}>Waiting for the main folder</span> — {holder ? `${holder} has it` : 'you have it'}; this task is {nth(ws.turnAt as number)}. What you write here goes to its agent when it gets its turn.
            </>
          )}
        </span>
        {holding ? (
          <Tip label={working ? 'Its agent is working: stop it or let it finish first' : 'Its uncommitted work is put aside for its next turn, and yours comes back'}>
            <Button size="small" variant="plain" icon="back" className={s.button} disabled={working} onClick={() => void api.workspaces.giveTurnBack(wsId).catch(() => undefined)}>
              Give It Back
            </Button>
          </Tip>
        ) : (
          <Tip label={`Whoever has the main folder puts their work aside; ${ws.name} works there now`}>
            <Button size="small" variant="plain" icon="play" className={s.button} onClick={() => void api.workspaces.takeTurn(wsId).catch(() => undefined)}>
              Take It Now
            </Button>
          </Tip>
        )}
      </div>
    </div>
  );
}
