/**
 * A whale talked to from outside Beluga (docs/sentinel-bots.md, Talked to from outside): where it
 * can be, and what a message that came from there carries. Browser-safe.
 */
export const OUTSIDE_APPS = ['slack', 'github', 'linear', 'discord', 'telegram'] as const;
export type OutsideApp = (typeof OUTSIDE_APPS)[number];

export const OUTSIDE_NAMES: Readonly<Record<OutsideApp, string>> = { slack: 'Slack', github: 'GitHub', linear: 'Linear', discord: 'Discord', telegram: 'Telegram' };

/** Where one whale can be talked to. None: only in Beluga, as every whale starts. */
export interface OutsideReach {
  readonly apps: readonly OutsideApp[];
  /** Others there may ask what it found. Its owner always may. */
  readonly others: boolean;
}

/** On a message in a whale's chat that was written somewhere else. */
export interface OutsideMark {
  readonly app: OutsideApp;
  /** Who wrote it, as that app names them. */
  readonly who: string;
  /** The place there, in words ("#bugs", "acme/web#12"). */
  readonly where?: string;
  readonly url?: string;
  /** The whale's owner wrote it (checked by that app's account). */
  readonly owner: boolean;
}

/** "Mia in #bugs on Slack". */
export const outsideWords = (m: OutsideMark): string => `${m.who}${m.where ? ` in ${m.where}` : ''} on ${OUTSIDE_NAMES[m.app]}`;
