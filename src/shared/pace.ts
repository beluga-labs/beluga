/** Background work (git status, pull requests, Claude Code's sessions, disk use…) runs this many times less often while Beluga holds back. */
export const SAVING_SLOWER = 4;

/** How often a recurring job runs: `ms`, or `SAVING_SLOWER` times that while Beluga holds back. */
export const pace = (ms: number, saving: boolean): number => (saving ? ms * SAVING_SLOWER : ms);

/** Whether calls to GitHub go less often now: saving power (core/power-saver.ts), or on a slow link (core/low-bandwidth). */
export const slowed = (state: { readonly powerSaving: boolean; readonly lowBandwidth: boolean }): boolean => state.powerSaving || state.lowBandwidth;
