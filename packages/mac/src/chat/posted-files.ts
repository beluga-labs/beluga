/**
 * Which files a chat on another computer posted are copied to this Mac on their own (BLG-1417):
 * those in a worktree's .beluga folder (its scratch folder's screenshots, logs and notes, its
 * reports). Source files it names are copied only when you use one. Browser-safe, no DOM.
 */
const POSTED = /(^|[\\/])\.beluga[\\/](scratch|reports)[\\/]/;

export const postedOnItsOwn = (path: string): boolean => POSTED.test(path);
