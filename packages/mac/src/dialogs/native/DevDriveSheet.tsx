import { duration } from '@beluga/shared/copy-choice.js';
import { formatBytes } from '@beluga/shared/format.js';
import { useCopyChoice } from '../../chat/CopyField.js';
import { FormSheet } from '../../components/FormSheet.js';
import { Icon } from '../../components/Icon.js';
import { useApi, useApp } from '../../lib/beluga.js';
import s from './dev-drive.module.css';

/** How many worktrees the picture shows (a few at once, as people work). */
const SHOWN = 3;

/**
 * What's a Dev Drive? (BLG-1062): for someone who's never heard of one. A picture first (today
 * each worktree is a whole copy; on a Dev Drive they share the main folder's space), in this
 * project's own sizes, then what happens in three steps and what it needs. Optional: Not Now goes
 * back to the project's settings, Open Windows Settings starts it.
 */
export function DevDriveSheet({ projectId, close, back }: { projectId: string; close: () => void; back: () => void }) {
  const api = useApi();
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  const choice = useCopyChoice(projectId);
  if (!project) return null;
  const w = choice?.weight;
  const size = w ? formatBytes(w.trackedBytes) : 'the whole project';
  const each = w ? duration(choice.fullSeconds) : 'a while';
  const totalToday = w ? formatBytes(w.trackedBytes * (SHOWN + 1)) : undefined;
  const rows = ['Worktree 1', 'Worktree 2', 'Worktree 3'];

  return (
    <FormSheet
      title="Make worktrees instant with a Dev Drive"
      intro={`Each new worktree of ${project.name} is a whole new copy of it today. A Dev Drive is a drive Windows 11 has for developers: on it, worktrees share the files they have in common, so a new one is ready in seconds and takes almost no space.`}
      submitLabel="Open Windows Settings"
      onSubmit={async () => {
        await api.projects.openDevDrive(projectId);
        close();
      }}
      cancelLabel="Not Now"
      onCancel={back}
      width={600}
    >
      <div className={s.compare} role="img" aria-label={`Today each worktree copies ${size}; on a Dev Drive they share it`}>
        <div className={s.side}>
          <span className={s.sideTitle}>
            <Icon name="clock" size={12} />
            Today
          </span>
          <div className={s.row}>
            <span>Main folder</span>
            <span className={`${s.bar} ${s.main}`} />
          </div>
          {rows.map((r) => (
            <div key={r} className={s.row}>
              <span>{r}</span>
              <span className={`${s.bar} ${s.copy}`} />
            </div>
          ))}
          <span className={s.total}>
            {totalToday ? <strong>{totalToday}</strong> : <strong>A copy each</strong>} on disk · {each} for each new one
          </span>
        </div>
        <div className={s.side}>
          <span className={s.sideTitle}>
            <Icon name="bolt" size={12} />
            On a Dev Drive
          </span>
          <div className={s.row}>
            <span>Main folder</span>
            <span className={`${s.bar} ${s.main}`} />
          </div>
          {rows.map((r) => (
            <div key={r} className={s.row}>
              <span>{r}</span>
              <span className={`${s.bar} ${s.shared}`}>
                <span className={s.own} />
              </span>
            </div>
          ))}
          <span className={s.total}>
            <strong>{w ? formatBytes(w.trackedBytes) : 'One copy'}</strong> on disk, plus each worktree’s own changes · seconds for each new one
          </span>
        </div>
      </div>
      <ol className={s.steps}>
        <li className={s.step}>
          <span className={s.num}>1</span>
          <span>
            <span className={s.stepTitle}>Windows makes the Dev Drive. </span>
            <span className={s.stepText}>In Settings › Disks & volumes, choose Create Dev Drive. It can be a file on the disk you have now: no new hardware, and nothing on your disk is erased.</span>
          </span>
        </li>
        <li className={s.step}>
          <span className={s.num}>2</span>
          <span>
            <span className={s.stepTitle}>Move {project.name} onto it. </span>
            <span className={s.stepText}>Move its folder to the new drive in File Explorer, then add it to Beluga from there.</span>
          </span>
        </li>
        <li className={s.step}>
          <span className={s.num}>3</span>
          <span>
            <span className={s.stepTitle}>New worktrees are instant. </span>
            <span className={s.stepText}>Beluga sees the Dev Drive and copies instantly from then on. Nothing else changes in how you work.</span>
          </span>
        </li>
      </ol>
      <p className={s.needs}>
        <Icon name="info" size={12} />
        <span>It needs Windows 11, your administrator password once, and 50 GB or more free for the drive (it only fills up as files go on it).</span>
      </p>
    </FormSheet>
  );
}
