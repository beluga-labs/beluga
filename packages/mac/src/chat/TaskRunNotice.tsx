import { memo } from 'react';
import { findIssue } from '@beluga/core/board/model.js';
import { TASK_RUN_LABEL, type TaskRunMark, taskRunText, taskRunTone } from '@beluga/shared/task-run-notice.js';
import { Icon, type IconName } from '../components/Icon.js';
import { useApp } from '../lib/beluga.js';
import { TonePill } from '../plans/marks.js';
import { TaskKeyChip, WorktreeChip } from '../tasks/TaskRef.js';
import n from './task-run.module.css';

const ICON: Readonly<Record<ReturnType<typeof taskRunTone>, IconName>> = { ok: 'check', error: 'alert', warn: 'hand', muted: 'stop' };

/**
 * A task this chat started ended its run or asks something (BLG-1258): Beluga's notice, not a
 * message from a person. The task's chip, what happened, and its worktree, on one quiet line.
 * A notice saved before it knew its worktree finds it through the task.
 */
export const TaskRunNotice = memo(function TaskRunNotice({ mark }: { mark: TaskRunMark }) {
  const worktree = useApp((s) => mark.worktree ?? findIssue(s.board, mark.key)?.worktrees.at(-1));
  const tone = taskRunTone(mark.outcome);
  return (
    <div className={n.notice} data-task-run={mark.outcome} data-task-key={mark.key} role="status" aria-label={`Beluga: ${taskRunText(mark)}`}>
      <span className={n.from}>
        <Icon name={ICON[tone]} size={11} />
        Beluga
      </span>
      <TaskKeyChip taskKey={mark.key} />
      <TonePill tone={tone}>{TASK_RUN_LABEL[mark.outcome]}</TonePill>
      {worktree ? <WorktreeChip id={worktree} /> : null}
    </div>
  );
});
