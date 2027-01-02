/**
 * What Beluga's start page shows (docs/web.md, "The start page"). main.ts decides, view.ts draws. Everything a computer
 * says in here (its name) is text from somebody's computer: drawn as text, never as HTML.
 */

export interface Computer {
  readonly id: string;
  readonly name: string;
}

export type Trouble =
  /** No answer yet: it's off, asleep or offline. Goes on by itself. */
  | 'away'
  /** This phone has no internet. */
  | 'offline'
  /** The code was used, or is older than ten minutes. */
  | 'old-code'
  /** It was removed on the computer: everything of it is gone here. */
  | 'removed'
  /** What was scanned or opened isn't a code of Beluga's. */
  | 'not-a-code'
  /** This computer runs a Beluga this page has no copy of (one built from its source, or newer than what's published). */
  | 'unpublished'
  /** This browser can't do what it needs. */
  | 'browser';

export type StartState =
  /** Nobody is connected here, and no code was scanned. */
  | { readonly at: 'welcome' }
  /** Opened inside another app (Instagram, WhatsApp): it has to be opened in Safari or Chrome. */
  | { readonly at: 'inside'; readonly link: string }
  /** A code was scanned while this phone already has computers: is it really yours? */
  | { readonly at: 'another'; readonly have: readonly Computer[] }
  /** Finding the computer and connecting to it. `slow`: it takes longer than usual; `around`: this network lets nothing straight through, the computer is opening a way around. */
  | { readonly at: 'connecting'; readonly computer?: Computer; readonly slow?: boolean; readonly around?: boolean }
  /** `first`: connecting it now, for the first time. `waitMs`: no try is taken before that. */
  | { readonly at: 'password'; readonly computer: Computer; readonly first: boolean; readonly wrong?: boolean; readonly busy?: boolean; readonly waitUntil?: number }
  /** Beluga's own code comes from this page's address. `part` 0 to 1. */
  | { readonly at: 'preparing'; readonly computer: Computer; readonly part: number; readonly mb: number }
  | { readonly at: 'trouble'; readonly what: Trouble; readonly computer?: Computer; /** It tries again by itself then. */ readonly nextAt?: number }
  /** Which one? Also where one is forgotten. */
  | { readonly at: 'computers'; readonly all: readonly Computer[]; readonly current?: string };

export interface StartActions {
  /** `another`: yes, connect it. */
  yes(): void;
  /** `another`: no; `computers`, `trouble`: back. */
  back(): void;
  password(text: string): void;
  again(): void;
  open(id: string): void;
  forget(id: string): void;
  computers(): void;
}

export interface StartView {
  show(state: StartState): void;
}
export type MakeView = (root: HTMLElement, actions: StartActions) => StartView;
