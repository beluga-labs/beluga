/**
 * A teamed project's env between teammates' Macs (core/team/env-share.ts, BLG-1071): what screens
 * see, and the rules both sides keep. Names only here, never a value. Browser-safe: the Mac app and
 * the phone run it.
 */

/** Variables Beluga keeps for the project (Settings › Environment), asked for like a file. */
export const TEAM_ENV_KEPT = '@beluga';

/** At most this many files, and keys in one, said or asked for at once. */
export const MAX_TEAM_ENV_FILES = 32;
export const MAX_TEAM_ENV_KEYS = 200;
/** What one hand-over may weigh, every value together. */
export const MAX_TEAM_ENV_BYTES = 256 * 1024;

/**
 * Keys that make a program run something else (a preload, a startup file, a shell's rc, git's ssh
 * command): never sent, never written, whoever asks. A teammate's value for one would run their
 * choice of code on your Mac the next time anything starts there.
 */
const RUNS_CODE = /^(NODE_OPTIONS|NODE_PATH|LD_PRELOAD|LD_LIBRARY_PATH|LD_AUDIT|DYLD_\w*|PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PERL5OPT|PERL5LIB|PERLLIB|RUBYOPT|RUBYLIB|BASH_ENV|ENV|ZDOTDIR|PROMPT_COMMAND|PATH|SHELL|HOME|GIT_\w*|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|ELECTRON_RUN_AS_NODE|EDITOR|VISUAL|PAGER|BROWSER|SSH_ASKPASS|SUDO_ASKPASS)$/;
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A key that may go to (and be written for) a teammate. */
export const teamKeyOk = (key: string): boolean => key.length <= 128 && KEY.test(key) && !RUNS_CODE.test(key.toUpperCase());

/** A value that may: one line, no NUL, not too long. */
export const teamValueOk = (value: string): boolean => value.length <= 32_000 && !/[\r\n\0]/.test(value);

/** What's wanted from one file (or TEAM_ENV_KEPT): the keys missing here. */
export interface TeamEnvWant {
  readonly path: string;
  readonly keys: readonly string[];
}

/** A teammate asking for env they lack on their Mac: names only. */
export interface TeamEnvAsk {
  readonly id: string;
  readonly peerId: string;
  readonly name: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly wants: readonly TeamEnvWant[];
  readonly at: number;
}

/** Send Once, Always for This Team (asks for this project send without asking), or Don't Send. */
export type TeamEnvChoice = 'once' | 'always' | 'never';

/** What this Mac asked a teammate for and waits on (the receiving side's line). */
export interface TeamEnvAsked {
  readonly peerId: string;
  readonly name: string;
  readonly keys: number;
  readonly at: number;
}

/** "STRIPE_KEY, DATABASE_URL and 3 more". */
export function keyList(keys: readonly string[], shown = 3): string {
  if (keys.length <= shown) return keys.length === 2 ? `${keys[0]} and ${keys[1]}` : keys.join(', ');
  return `${keys.slice(0, shown).join(', ')} and ${keys.length - shown} more`;
}

/** Where a want comes from, in words. */
export const wantPlace = (w: Pick<TeamEnvWant, 'path'>): string => (w.path === TEAM_ENV_KEPT ? 'the variables Beluga keeps' : w.path);

export const wantedKeys = (wants: readonly TeamEnvWant[]): number => wants.reduce((n, w) => n + w.keys.length, 0);

/** "Ata asks for 3 keys their .env lacks for acme/api". */
export function teamEnvWords(ask: Pick<TeamEnvAsk, 'name' | 'projectName' | 'wants'>): string {
  const n = wantedKeys(ask.wants);
  const where = ask.wants.length === 1 ? wantPlace(ask.wants[0]!) : `${ask.wants.length} env files`;
  return `${ask.name} asks for ${n === 1 ? '1 key' : `${n} keys`} from ${where} for ${ask.projectName}`;
}

/** The names, file by file: ".env: STRIPE_KEY, DATABASE_URL · apps/web/.env.local: NEXT_PUBLIC_URL". */
export const teamEnvDetail = (wants: readonly TeamEnvWant[]): string => wants.map((w) => `${wantPlace(w)}: ${keyList(w.keys, 6)}`).join(' · ');

/** What the team has that this Mac lacks: for each of their files, the keys not here (none: nothing missing). */
export function missingFrom(theirs: readonly TeamEnvWant[], mine: ReadonlyMap<string, ReadonlySet<string>>): TeamEnvWant[] {
  const out: TeamEnvWant[] = [];
  for (const f of theirs.slice(0, MAX_TEAM_ENV_FILES)) {
    const have = mine.get(f.path);
    const keys = [...new Set(f.keys)].filter((k) => teamKeyOk(k) && !have?.has(k)).slice(0, MAX_TEAM_ENV_KEYS).sort();
    if (keys.length) out.push({ path: f.path, keys });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** One string for a set of wants, to tell one from another (asked already, said no to). */
export const wantsPrint = (wants: readonly TeamEnvWant[]): string => wants.map((w) => `${w.path}:${w.keys.join(',')}`).join('|');
