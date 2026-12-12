import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Claude Code deletes a conversation this many days after its last message, unless its settings say otherwise. */
export const CLAUDE_KEEPS_DAYS = 30;

/** `cleanupPeriodDays` of Claude Code's own settings. */
export function claudeKeepsDays(home: string): number {
  try {
    const { cleanupPeriodDays: days } = JSON.parse(readFileSync(path.join(home, 'settings.json'), 'utf8')) as { readonly cleanupPeriodDays?: unknown };
    return typeof days === 'number' && days >= 0 ? days : CLAUDE_KEEPS_DAYS;
  } catch {
    return CLAUDE_KEEPS_DAYS;
  }
}
