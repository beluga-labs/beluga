// Relative paths (not @beluga/…) so the unit tests at the repo root can load this model too.
import type { LogItem } from '../../../../src/core/store.js';
import { type TaskRunMark, oldTaskRunNotice } from '../../../../src/shared/task-run-notice.js';

/**
 * A task-run notice in the chat (BLG-1258): Beluga's line, with its mark; or a line saved before
 * then as your message, whose words are exactly a notice's. Either way it's drawn as Beluga's notice.
 */
export function taskRunNoticeOf(item: LogItem, selfId: string): TaskRunMark | undefined {
  if (item.type === 'system') return item.taskRun;
  return item.type === 'chat' ? oldTaskRunNotice(item, selfId) : undefined;
}
