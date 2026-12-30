import type { Access, Bot, Initiative, Sentinel } from './model.js';

/**
 * How far a whale goes, as one choice (docs/sentinel-bots.md, What I may do). Each level stands for
 * an access and an initiative together. Reading it never changes anything: a whale whose two
 * settings fit no level is Custom, and keeps exactly what it had. Pure and browser-safe.
 */
export const LEVELS = ['watch', 'suggest', 'prepare', 'handle'] as const;
export type Level = (typeof LEVELS)[number];

export const LEVEL_IS: Readonly<Record<Level, { readonly access: Access; readonly initiative: Initiative; readonly label: string; readonly says: string }>> = {
  watch: { access: 'look', initiative: 'tell', label: 'Watch', says: 'I look, and tell you what I see. I change nothing.' },
  suggest: { access: 'look', initiative: 'suggest', label: 'Suggest', says: 'I work out what could be done, and you pick. I change nothing before your tap.' },
  prepare: { access: 'work', initiative: 'suggest', label: 'Prepare', says: 'I get the fix ready in a worktree of its own. You look at it and decide.' },
  handle: { access: 'work', initiative: 'act', label: 'Handle It', says: 'I go ahead by myself in worktrees, and tell you what I did. A merge still waits for you.' },
};

/** The level its settings are now; undefined: Custom. */
export function levelOf(s: Pick<Sentinel, 'access'> & { readonly bot?: Pick<Bot, 'initiative'> }): Level | undefined {
  const initiative = s.bot?.initiative ?? 'suggest';
  return LEVELS.find((l) => LEVEL_IS[l].access === s.access && LEVEL_IS[l].initiative === initiative);
}
