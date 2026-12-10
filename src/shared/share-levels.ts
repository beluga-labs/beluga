import type { WsRole } from '../protocol.js';

/**
 * What a friend you share with can do (BLG-1019): see it, chat (and ask your agent), or fork it to
 * their computer. A fork can also bring the secrets you ticked in What Forks Bring: that is a switch
 * beside "Can fork", not a level of its own in the menu. Underneath it's still a role (view /
 * contribute) plus, for forks, a fork grant. Browser-safe: the Mac's sheets, the core and the phone
 * read the same words.
 */

/** May fork: the code and its context, or those and the secrets you ticked. */
export type ForkGrant = 'code' | 'secrets';
/** What a friend's Mac is told: `none` (no fork), or the grant. Unset: an older Mac's, where "work here" could fork. */
export type ForksSaid = 'none' | ForkGrant;

/** `secrets` is "Can fork" with its secrets switch on. */
export type ShareLevel = 'view' | 'contribute' | 'fork' | 'secrets';
/** What a menu offers: "Can fork" once, whatever its secrets switch says. */
export type MenuLevel = Exclude<ShareLevel, 'secrets'>;

export interface ShareLevelInfo {
  readonly value: MenuLevel;
  readonly label: string;
  readonly description: string;
}

export const SHARE_LEVELS: readonly ShareLevelInfo[] = [
  { value: 'view', label: 'Can see', description: 'Read-only' },
  { value: 'contribute', label: 'Can chat', description: 'Chats with your agent' },
  { value: 'fork', label: 'Can fork', description: 'Can copy it to their computer' },
];

/** The words of the secrets switch beside "Can fork". */
export const SECRETS_SWITCH = { label: 'Include secrets', short: 'With secrets', detail: 'Their forks get the secrets you ticked in What Forks Bring' } as const;

/** The levels a place offers: forks only where there's a project to fork (a worktree, a project with a folder). */
export const levelsFor = (forks: boolean): readonly ShareLevelInfo[] => (forks ? SHARE_LEVELS : SHARE_LEVELS.slice(0, 2));

export function levelOf(role: WsRole, fork?: ForkGrant): ShareLevel {
  if (role !== 'contribute') return 'view';
  return fork === 'secrets' ? 'secrets' : fork === 'code' ? 'fork' : 'contribute';
}

/** A level as its menu shows it: with secrets is still "Can fork". */
export const menuLevel = (level: ShareLevel): MenuLevel => (level === 'secrets' ? 'fork' : level);

/** Whether a level may fork (with or without secrets), so its secrets switch shows. */
export const forksAt = (level: ShareLevel): boolean => level === 'fork' || level === 'secrets';

/** A menu's level with the secrets switch: on turns "Can fork" into forks with secrets; it means nothing elsewhere. */
export const withSecrets = (level: MenuLevel, secrets: boolean): ShareLevel => (level === 'fork' && secrets ? 'secrets' : level);

/** A level as what the share call takes: its role, and its fork said outright (`none` takes one away). */
export function grantOfLevel(level: ShareLevel): { readonly role: WsRole; readonly fork: ForkGrant | 'none' } {
  if (level === 'view') return { role: 'view', fork: 'none' };
  if (level === 'fork') return { role: 'contribute', fork: 'code' };
  if (level === 'secrets') return { role: 'contribute', fork: 'secrets' };
  return { role: 'contribute', fork: 'none' };
}

/** Whether a friend's shared project lets you fork it: what its owner said, or (an older Mac's) whether you work there. */
export function mayFork(project: { readonly role: WsRole; readonly forks?: ForksSaid }): boolean {
  return project.forks === undefined ? project.role === 'contribute' : project.forks !== 'none';
}

/** What a friend can do at a level, in a toast: "Mia can now fork it with secrets". */
export function levelWords(level: ShareLevel): string {
  return level === 'view' ? 'can now follow along' : level === 'contribute' ? 'can now chat with you' : level === 'fork' ? 'can now chat and fork it' : 'can now chat and fork it with secrets';
}
