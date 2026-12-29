import type { HomeOwner } from '../member-home.js';
import type { SavedTool } from './book.js';

/**
 * Whose tools a run on a factory uses. Pure.
 *
 *  - A member's own turn (a chat of theirs, their whale, what the factory covers for them): their tools,
 *    and those of the factory's own that an admin opened to everyone. Theirs win over one of the same name.
 *  - The factory's own work (no member's account): the factory's tools.
 *  - A member's turn that acts for nobody (someone else wrote into it, or anyone may have written what it
 *    reads): only what is open to everyone.
 */
export type ToolsFor = { readonly kind: 'factory' } | { readonly kind: 'member'; readonly peer: string } | { readonly kind: 'nobody' };

/** `turn`: whose turn it is ('' the factory's own; undefined: not one of its items). `acts`: the member the run acts for now. */
export function toolsFor(turn: string | undefined, acts: string | undefined): ToolsFor {
  if (turn === '') return { kind: 'factory' };
  if (turn === undefined) return acts === undefined ? { kind: 'factory' } : { kind: 'member', peer: acts };
  return acts === turn ? { kind: 'member', peer: turn } : { kind: 'nobody' };
}

export interface RunTool {
  readonly owner: HomeOwner;
  readonly tool: SavedTool;
}

export function runTools(who: ToolsFor, list: (owner: HomeOwner) => readonly SavedTool[]): RunTool[] {
  const own = list('').filter((t) => t.on).map((tool) => ({ owner: '', tool }));
  if (who.kind === 'factory') return own;
  const mine = who.kind === 'member' ? list(who.peer).filter((t) => t.on).map((tool) => ({ owner: who.peer, tool })) : [];
  // One of theirs that is off, or not signed in, still stands before the factory's: never the other account by itself.
  const named = new Set((who.kind === 'member' ? list(who.peer) : []).map((t) => t.name.toLowerCase()));
  return [...mine, ...own.filter(({ tool }) => tool.forAll && !named.has(tool.name.toLowerCase()))];
}
