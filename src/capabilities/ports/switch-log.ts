/** What you chose about the switch to the search, and what Beluga has to remember to ask you well. */
export interface SwitchChoice {
  readonly on: boolean;
  /** When it was turned on last (epoch ms): what is counted since says how it goes. */
  readonly since?: number;
  /** Folders of the projects that keep their agents' own tools. */
  readonly without: readonly string[];
  /** The last time Beluga proposed it, with the result it had. */
  readonly proposed?: { readonly at: number; readonly top5: number };
  /** You said no to that one. */
  readonly no?: true;
  /** What your agents did with the search since it's on. */
  readonly seen: Readonly<Record<SeenEvent, number>>;
}
export const SEEN = ['finds', 'unused', 'calls', 'failed', 'unknown'] as const;
/** `unused`: searches no call came after. `unknown`: tools asked for by a name the run didn't have. */
export type SeenEvent = (typeof SEEN)[number];
export const NOTHING_SEEN: SwitchChoice['seen'] = { finds: 0, unused: 0, calls: 0, failed: 0, unknown: 0 };
export const NO_CHOICE: SwitchChoice = { on: false, without: [], seen: NOTHING_SEEN };

export interface SwitchKept {
  get(): SwitchChoice;
  put(choice: SwitchChoice): void;
}
