import { duration } from '@beluga/shared/copy-choice.js';
import { formatBytes } from '@beluga/shared/format.js';
import { useCopyChoice } from '../../chat/CopyField.js';
import { FormSheet } from '../../components/FormSheet.js';
import { Button } from '../../components/ui.js';
import { Icon } from '../../components/Icon.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { useActions } from '../../lib/actions.js';
import { ASSISTANT_TITLE } from '@beluga/shared/assistant.js';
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
  const actions = useActions();
  const { client } = useBeluga();
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  const choice = useCopyChoice(projectId);
  if (!project) return null;
  const w = choice?.weight;
  const size = w ? formatBytes(w.trackedBytes) : 'the whole project';
  const each = w ? duration(choice.fullSeconds) : 'a while';
  const totalToday = w ? formatBytes(w.trackedBytes * (SHOWN + 1)) : undefined;
  const rows = ['Worktree 1', 'Worktree 2', 'Worktree 3'];
  // Set It Up for Me (BLG-1069): Your PC does it with you, in a chat of its own; the steps say what it does.
  const steps: ReadonlyArray<readonly [string, string]> = [
    [`${ASSISTANT_TITLE} makes the Dev Drive.`, 'Windows asks for your administrator password once. It’s a file on the disk you have now: no new hardware, and nothing on your disk is erased.'],
    [`It moves ${project.name} onto it.`, 'It copies the project, checks every file, and leaves a link at its old place, so your editor, your engine and Beluga still find it there. The old copy goes to the Recycle Bin.'],
    ['New worktrees are instant.', 'Nothing else changes in how you work. It tells you what it does at each step and asks before the big ones.'],
  ];

  return (
    <FormSheet
      title="Make worktrees instant with a Dev Drive"
      intro={`Each new worktree of ${project.name} is a whole new copy of it today. A Dev Drive is a drive Windows 11 has for developers: on it, worktrees share the files they have in common, so a new one is ready in seconds and takes almost no space.`}
      submitLabel="Set It Up for Me"
      onSubmit={async () => {
        // A new chat with Your PC, which does it with you; you land in it.
        const chat = await api.projects.devDriveChat(projectId);
        close();
        if (chat) actions.run({ type: 'view', view: { kind: 'assistant', chat } });
      }}
      footer={
        <span className={s.others}>
          <Button
            size="small"
            variant="plain"
            icon="rows"
            onClick={() =>
              void api.projects.setCopy(projectId, 'turns').then(() => {
                close();
                toast(client, `${project.name}’s tasks take turns in its main folder now, one at a time. Change it any time in Project Settings › New worktrees`, 'success');
              }, () => undefined)
            }
          >
            Work in the Main Folder
          </Button>
        </span>
      }
      cancelLabel="Keep Separate Copies"
      onCancel={back}
      width={600}
      scrolls
    >
      <div className={s.body} data-sheet-scroll>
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
        {steps.map(([title, text], i) => (
          <li key={title} className={s.step}>
            <span className={s.num}>{i + 1}</span>
            <span>
              <span className={s.stepTitle}>{title.trim()} </span>
              <span className={s.stepText}>{text}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className={s.myselfLine}>
        {`${ASSISTANT_TITLE} is Beluga’s assistant for this computer: you’ll see each step in a chat with it. Rather do it yourself? `}
        <button type="button" className={s.myself} onClick={() => void api.projects.openDevDrive(projectId).then(close, () => undefined)}>
          Open Windows Settings
        </button>
      </p>
      <div className={s.otherWays}>
        <span className={s.stepTitle}>Or, without a Dev Drive</span>
        <span>
          <strong>Work in the Main Folder:</strong> no copies at all. Tasks take turns in {project.name}’s own folder, one at a time, each on its own branch; your own unsaved work there is put aside while a task has it.
        </span>
        <span>
          <strong>Keep Separate Copies:</strong> nothing changes. Each worktree is its own copy{w && choice?.leanPossible ? ', without the heavy asset folders' : ''}, and several can work at once.
        </span>
        <span className={s.anyTime}>You can change this any time in {project.name}’s Project Settings › New worktrees.</span>
      </div>
      <p className={s.needs}>
        <Icon name="info" size={12} />
        <span>It needs Windows 11, your administrator password once, and 50 GB or more free for the drive (it only fills up as files go on it).</span>
      </p>
      </div>
    </FormSheet>
  );
}
