/**
 * Whether your agents find their tools and skills through Beluga's search, and what Beluga knows
 * before it asks you to switch (src/capabilities/switching.ts). Browser-safe.
 */

/** What waits for your yes or no. Its words are made in the daemon, so the Mac and the phone say the same. */
export interface SearchProposal {
  readonly id: string;
  readonly at: number;
  readonly title: string;
  readonly detail: string;
}

/** The part every screen gets. */
export interface SearchSwitchState {
  readonly on: boolean;
  readonly proposal?: SearchProposal;
}

export interface SearchSwitchView extends SearchSwitchState {
  /** "Your own connections" is on: without it there is nothing to search. */
  readonly available: boolean;
  /** The comparison reached its bar. */
  readonly ready: boolean;
  /** What the bar still misses, in words. */
  readonly missing: readonly string[];
  /** About how many tokens less a new Claude chat starts with, as it's set up now. */
  readonly saves: number;
  /** Servers your agents keep to themselves, and why. */
  readonly stays: ReadonlyArray<{ readonly name: string; readonly why: 'sign-in' | 'failed' | 'starting' }>;
  /** Your Claude hooks that are for an MCP tool: they don't run for a tool called through the search. */
  readonly hooks: readonly string[];
  readonly projects: ReadonlyArray<{ readonly root: string; readonly name: string; readonly on: boolean }>;
  /** Since it's on. */
  readonly since?: number;
  readonly seen: { readonly finds: number; readonly unused: number; readonly calls: number; readonly failed: number; readonly unknown: number };
}
