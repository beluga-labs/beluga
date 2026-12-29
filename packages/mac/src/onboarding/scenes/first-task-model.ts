/**
 * The first task's beats (FirstTask.tsx), in ms: the words are typed · sent · the agent reads, edits
 * and tests while two more tasks start · it's ready and waits for Merge · merged.
 */
export const FIRST_TASK_BEATS = [2600, 900, 1500, 1500, 1500, 4200, 3200] as const;
export const SENT = 1;
export const READING = 2;
export const EDITING = 3;
export const TESTING = 4;
export const DONE = 5;
export const MERGED = 6;

/** When each task starts. The first is yours; the others start while it runs. */
export const STARTS = [SENT, EDITING, TESTING] as const;
export const tasksAt = (beat: number): number => STARTS.filter((from) => beat >= from).length;

/** What a still scene (Reduce Motion) holds on: the change, ready to look at. */
export const FIRST_TASK_REST = DONE;

/** The beat each of the three parts starts at: say it, the agent works, you merge. */
export const PARTS = [0, READING, DONE] as const;

/** Which part a beat belongs to. */
export const partOf = (beat: number): number => (beat >= DONE ? 2 : beat >= READING ? 1 : 0);
