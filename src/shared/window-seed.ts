/**
 * What a browser on the web port takes over from the Beluga app on the computer (docs/web.md, "The same
 * Beluga"): the window's own choices, which each window keeps in its own storage. The app sends them to the
 * daemon (`web.window`), the daemon writes them into the page, and the page puts them in its storage before
 * anything reads it (packages/mac/public/web-start.js). Browser-safe, no imports.
 */

/** The window's storage keys a browser takes over whole: how lists look, what was already explained. Never text you wrote. */
export const SEED_KEYS = [
  'beluga.onboarding.v1',
  'beluga.language',
  'beluga.overview.v1',
  'beluga.tasks.v1',
  'beluga.tasks.v2',
  'beluga.groupFolds.v1',
  'beluga.issues.v1',
  'beluga.prChecksFold.v1',
  'beluga.plan.v1',
  'beluga.plan.folds.v1',
  'beluga.mergeMethod',
  'beluga.worktreeBase',
  'beluga.devDriveAsked',
  'beluga.earnings.hint.v1',
  'beluga.earnings.open.v1',
  'beluga.earnings.range.v1',
  'beluga.call.coach.watch.v1',
  'beluga.call.coach.share.v1',
  'beluga.stats.range',
  'beluga.stats.mode',
  'beluga.stats.metric',
  'beluga.stats.by',
  'beluga.usage.sort',
  'beluga.usage.title',
  'beluga.sessions.kind',
  'beluga.board.range',
  'sentinel.whales.told',
  'sentinel.board.grouped',
] as const;

/** The preferences (lib/prefs.ts), taken over one by one. */
export const SEED_PREFS = 'beluga.prefs.v1';

/** Preferences that are about one screen or one device: each browser keeps its own. */
export const OWN_PREFS: ReadonlySet<string> = new Set([
  'sidebar', 'sidebarWidth', 'inspector', 'panelWidth', 'planPanelWidth', 'panelShown', 'dockLayouts', 'centerTabs', 'panelLayout', 'paneSplit', 'bottomOpen', 'planDockOpen', 'panelSplit', 'panelSplitSide',
  'callChatWidth', 'callScreenPart', 'callFacesPart', 'termIn', 'drawer', 'drawerSize', 'visualsWidth', 'bothChat', 'chatTabs', 'convoModes', 'voiceMic', 'voiceAnyApp', 'voicePill', 'voiceHistory',
]);

/** Everything at most: a page with more than this in it isn't worth its first paint. */
export const MAX_SEED_CHARS = 200_000;

export type WindowSeed = Readonly<Record<string, string>>;

/** What the app sends: the keys above from its storage, with the preferences less each screen's own. */
export function windowSeed(read: (key: string) => string | null): WindowSeed {
  const kept = SEED_KEYS.flatMap((key): Array<[string, string]> => {
    const value = read(key);
    return value === null ? [] : [[key, value]];
  });
  return Object.fromEntries([...kept, ...prefsOf(read(SEED_PREFS))]);
}

function prefsOf(raw: string | null): Array<[string, string]> {
  if (raw === null) return [];
  try {
    const shared = Object.entries(JSON.parse(raw) as Record<string, unknown>).filter(([name]) => !OWN_PREFS.has(name));
    return [[SEED_PREFS, JSON.stringify(Object.fromEntries(shared))]];
  } catch {
    return [];
  }
}

/** Only known keys, as text, and not too much of it: what the daemon keeps. */
export function cleanSeed(values: Readonly<Record<string, unknown>>): WindowSeed {
  const known = new Set<string>([...SEED_KEYS, SEED_PREFS]);
  const kept = Object.entries(values).filter((e): e is [string, string] => known.has(e[0]) && typeof e[1] === 'string');
  return kept.reduce((n, [k, v]) => n + k.length + v.length, 0) > MAX_SEED_CHARS ? {} : Object.fromEntries(kept);
}
