import { Icon } from '../components/Icon.js';
import { Tip } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import s from './draft.module.css';

/**
 * In a project whose tasks take turns in its main folder (BLG-1068), where a new task's box would
 * pick how its worktree is made: where it will work, and whether it starts now or waits (and for whom).
 */
export function TurnsNote({ projectId }: { projectId: string }) {
  const line = useApp((st) => {
    const ws = st.projects.find((p) => p.id === projectId)?.workspaces ?? [];
    return { holder: ws.find((w) => w.turnAt === 'holding')?.name, waiting: ws.filter((w) => typeof w.turnAt === 'number').length };
  }, (a, b) => a.holder === b.holder && a.waiting === b.waiting);
  const when = line.holder ? `waits for ${line.holder}${line.waiting ? ` and ${line.waiting} more` : ''}` : 'starts now';
  return (
    <Tip label="Tasks in this project take turns in its main folder, each on its own branch; your own unsaved work there is put aside while one has it. Change it in Project Settings › New worktrees">
      <span className={s.field}>
        <Icon name="rows" size={12} />
        <span className={s.fieldLabel}>In the main folder · {when}</span>
      </span>
    </Tip>
  );
}
