/** Low-bandwidth mode (core/low-bandwidth): for a slow internet link. Browser-safe. */
export const LOW_BANDWIDTH = ['off', 'auto', 'on'] as const;
export type LowBandwidth = (typeof LOW_BANDWIDTH)[number];

/** What its bar offers to turn it off for. */
export const LOW_BANDWIDTH_PAUSES = [
  { label: 'For 1 Hour', ms: 60 * 60_000 },
  { label: 'For 1 Day', ms: 24 * 60 * 60_000 },
] as const;

/** A chat this big, in tokens, is asked about before it is sent on a slow link. */
export const LARGE_CHAT_TOKENS = 200_000;

export interface LowBandwidthPrefs {
  readonly lowBandwidth: LowBandwidth;
  /** Turned off until then (epoch ms). */
  readonly lowBandwidthOffUntil?: number | undefined;
}

/** Whether the mode is on now; `slow`: the link was found slow. */
export const lowBandwidthNow = (prefs: LowBandwidthPrefs, slow: boolean, now: number): boolean =>
  !(prefs.lowBandwidthOffUntil !== undefined && now < prefs.lowBandwidthOffUntil) && (prefs.lowBandwidth === 'on' || (prefs.lowBandwidth === 'auto' && slow));

/** Why a message waits, for its card. */
export const SLOW_LINK_WAIT = 'Waiting: slow internet, one agent at a time';
/** The same for one you chose not to send now. */
export const LARGE_CHAT_WAIT = 'Not sent: this chat is large and the internet is slow';
