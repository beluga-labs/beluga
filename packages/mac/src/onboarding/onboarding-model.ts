/**
 * The first time Beluga opens, in a few short steps: a welcome, how it works shown on one task, your
 * agent found (BLG-507), how it looks, how much it asks, how it reaches you, the macOS permissions,
 * usage statistics (only a build that can send them), and your first project. Everything has a good
 * default and its place in Settings. It shows
 * once per computer. Updating the app never brings it back (the mark is kept with this window's own
 * storage, which an update leaves alone), and someone who used Beluga before it existed never
 * sees it either. File › Onboard Again (or Help › Welcome to Beluga, or the palette) shows it again.
 * Quit halfway the first time (or macOS's "Quit & Reopen" after a permission) and it opens where it was left.
 */

/** Where the mark that you've been through it is kept. */
export const DONE_KEY = 'beluga.onboarding.v1';
/** The step it was on, so quitting halfway the first time comes back to it. */
export const PLACE_KEY = 'beluga.onboarding.place.v1';
/** How long after leaving the permissions in a replay reopening still comes back to them. */
export const RESUME_MS = 15 * 60 * 1000;
/** Beluga's own window preferences (lib/prefs.ts): there only once someone has used the app. */
export const PREFS_KEY = 'beluga.prefs.v1';
/** `?welcome` in the address shows it whatever the mark says (screenshots, development). */
export const FORCE_PARAM = 'welcome';
/** The document event File › Onboard Again, Help › Welcome to Beluga and the palette send to show it again. */
export const SHOW_WELCOME = 'beluga:welcome';

export const STEPS = ['hello', 'how', 'yourAgents', 'look', 'asks', 'reach', 'access', 'share', 'ready'] as const;
export type Step = (typeof STEPS)[number];

/**
 * The steps shown here: usage statistics (`share`, BLG-922) only in a build that can send them
 * (Beluga's own releases), the macOS permissions (`access`) only in the app on a Mac.
 */
export const stepsFor = (has: { readonly share: boolean; readonly access: boolean }): readonly Step[] => STEPS.filter((st) => (st !== 'share' || has.share) && (st !== 'access' || has.access));

export interface DoneMark {
  /** The app's version when you finished (or skipped). */
  readonly version: string;
  readonly at: number;
  /** Finished every step, left early, or still in it (quit halfway: it shows again). */
  readonly how: 'finished' | 'skipped' | 'started';
}

/** What `shouldShow` reads: a localStorage, or a stand-in for one in a test. */
export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function readMark(raw: string | null): DoneMark | undefined {
  if (raw === null) return undefined;
  try {
    const mark = JSON.parse(raw) as Partial<DoneMark>;
    return mark.how === 'finished' || mark.how === 'skipped' || mark.how === 'started' ? (mark as DoneMark) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether to show it now: asked for, or never finished it. Someone with preferences but no mark
 * used Beluga before the onboarding existed, and isn't shown it. (Picking a theme in it writes
 * preferences too, so it marks itself `started` first: quit halfway and it's back next time.)
 */
export function shouldShow(store: Store, search = '', now = Date.now()): boolean {
  if (new URLSearchParams(search).has(FORCE_PARAM)) return true;
  if (resumeAt(store, now)) return true;
  try {
    const raw = store.getItem(DONE_KEY);
    const mark = readMark(raw);
    if (mark) return mark.how === 'started';
    // A mark that can't be read: treat it as done rather than showing it on every launch.
    if (raw !== null) return false;
    return store.getItem(PREFS_KEY) === null;
  } catch {
    // No storage to read: showing it every launch would be worse than not at all.
    return false;
  }
}

export function saveMark(store: Store, version: string, how: DoneMark['how'], now = Date.now()): DoneMark {
  const mark: DoneMark = { version, at: now, how };
  try {
    store.setItem(DONE_KEY, JSON.stringify(mark));
  } catch {
    // Storage full or off: it shows again next time, which is the lesser problem.
  }
  return mark;
}

/** Whether it was finished or skipped before (a replay then leaves that mark alone). */
export function wasDone(store: Store): boolean {
  try {
    const mark = readMark(store.getItem(DONE_KEY));
    return mark !== undefined && mark.how !== 'started';
  } catch {
    return false;
  }
}

/** Keep the step it's on (every step), so a quit and reopen comes back to it. */
export function savePlace(store: Store, step: Step, now = Date.now()): void {
  try {
    store.setItem(PLACE_KEY, JSON.stringify({ step, at: now }));
  } catch {
    // It starts from the welcome next time instead.
  }
}

/** Finished or skipped: nothing to come back to. */
export function clearPlace(store: Store): void {
  try {
    store.removeItem?.(PLACE_KEY);
  } catch {
    // Left behind, it's only read while the welcome would show anyway.
  }
}

/**
 * Where to pick up on launch: the first time through, wherever it was left. In a replay (the mark says
 * finished or skipped) only the permissions, left a few minutes ago: that's macOS's "Quit & Reopen".
 * A step an older Beluga had starts from the welcome.
 */
export function resumeAt(store: Store, now = Date.now()): Step | undefined {
  try {
    const raw = store.getItem(PLACE_KEY);
    if (raw === null) return undefined;
    const place = JSON.parse(raw) as { step?: unknown; at?: unknown };
    const step = STEPS.find((st) => st === place.step);
    if (!step || step === 'hello') return undefined;
    if (!wasDone(store)) return step;
    return step === 'access' && typeof place.at === 'number' && now - place.at >= 0 && now - place.at < RESUME_MS ? step : undefined;
  } catch {
    return undefined;
  }
}

export const stepIndex = (step: Step, steps: readonly Step[] = STEPS): number => steps.indexOf(step);

/** The step `by` places along (clamped to the first and last); a step not in `steps` counts from its place in all of them. */
export function stepBy(step: Step, by: number, steps: readonly Step[] = STEPS): Step {
  const at = steps.indexOf(step);
  const from = at >= 0 ? at : steps.findIndex((st) => STEPS.indexOf(st) > STEPS.indexOf(step)) - (by > 0 ? 1 : 0);
  const i = Math.min(steps.length - 1, Math.max(0, from + by));
  return steps[i]!;
}

/** First run with an account already (BLG-1346): after an account file, you know Beluga, so the setup goes on from your agents. */
export const afterAccountFile = (): Step => 'yourAgents';

/**
 * First run on another device of yours (BLG-1398): the welcome's I Already Use Beluga adds it to your
 * devices with no file and no passphrase. Your other Mac or PC finds it on the same network, or takes
 * its code. Joined, the setup goes on from your agents, as after an account file.
 */
export const JOIN_DEVICES = {
  label: 'I Already Use Beluga',
  detail: 'Add this computer to your devices from your other Mac or PC: no file, no password.',
} as const;
