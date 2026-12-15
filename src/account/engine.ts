import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import type { SwappableIdentity } from '../core/identity.js';
import { DeviceRoster } from '../companion/protocol.js';
import { CARRIED_SETTINGS, IDENTITY_FILE, NETWORK_DIRS, NETWORK_FILES } from '../machines/always-on-bundle.js';
import { generateIdentity, type Identity, identityFromPem } from '../net/crypto.js';
import { readJson } from '../net/mesh/files.js';
import { type AccountContents, type AccountFileEntry, readAccountFile, writeAccountFile } from './file.js';
import { entryPath, listFile, settingsFile } from './paths.js';
import { accountInPlace, forgetAccount, importParked, isParked, listAccounts, markSaved, parkAccount, recoverAccountMove, rememberAccount, restoreAccount, setActiveAccount } from './store.js';

/**
 * Signing out, in and switching while Beluga runs (BLG-1345). The daemon's parts that are you on
 * the network (the friends network, the companion host with Machines, FriendsLink and the lease,
 * calls) stop, the account's files are parked (store.ts) or restored, the identity is swapped
 * (core/identity.ts), and the parts start again: no restart. Everything else is the device's and goes
 * on: projects, worktrees, runs, the board.
 *
 * Signed out, the daemon runs on a one-off key nobody knows, never saved, and starts nothing of
 * the account: a run that needs a friend finds the network off.
 */

export interface AccountHooks {
  /** ~/.beluga. */
  readonly home: string;
  readonly you: SwappableIdentity;
  /** Stop everything that is you on the network (it may already be stopped). */
  readonly stopAccount: () => Promise<void>;
  /** Start it again with the identity now in place. */
  readonly startAccount: () => Promise<void>;
  /** Who you are, for the list and the file's header. */
  readonly name?: () => string | undefined;
  /** The account changed: screens read account.status again. */
  readonly onChange?: () => void;
  readonly log?: (line: string) => void;
  /** Lower only in tests. */
  readonly scrypt?: { N: number; r: number; p: number };
}

export interface AccountView {
  readonly peerId: string;
  readonly name: string;
  readonly lastUsed: number;
  readonly saved?: number;
  readonly active: boolean;
}

export interface AccountStatus {
  readonly signedIn: boolean;
  /** Who you are, signed in. */
  readonly peerId?: string;
  readonly name?: string;
  /** When an account file of you was last saved; none: never (Sign Out asks to save one first). */
  readonly saved?: number;
  /** The accounts kept on this device, most recent first. */
  readonly accounts: readonly AccountView[];
}

export type SignIn = { readonly peerId: string } | { readonly file: Uint8Array; readonly passphrase?: string };

export interface SignedIn extends AccountStatus {
  /** Where the account came from: kept on this device, or the file (a copy kept here was used instead of the file). */
  readonly from: 'kept' | 'file' | 'already';
}

/** Signed out at start: an account list here, and no account in place. A fresh install is not signed out. */
export function signedOutAtStart(home: string): boolean {
  recoverAccountMove(home);
  return !accountInPlace(home) && existsSync(listFile(home));
}

/** The identity in place, read (never made). */
function identityInPlace(home: string): Identity {
  const raw = readJson(entryPath(home, IDENTITY_FILE)) as { privateKey?: unknown } | undefined;
  if (typeof raw?.privateKey !== 'string') throw new Error('The account here has no readable identity.');
  return identityFromPem(raw.privateKey);
}

function settingsHere(home: string): Record<string, unknown> {
  const raw = readJson(settingsFile(home));
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/** What an account file of the account in place holds: identity, network files, carried settings, roster. */
export function accountContentsHere(home: string, now = Date.now()): AccountContents {
  const files: AccountFileEntry[] = [];
  const add = (rel: string): void => {
    const abs = entryPath(home, rel);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      return;
    }
    if (st.isDirectory()) for (const name of readdirSync(abs).sort()) add(`${rel}/${name}`);
    else if (st.isFile()) files.push({ path: rel, data: new Uint8Array(readFileSync(abs)) });
  };
  for (const rel of [IDENTITY_FILE, ...NETWORK_FILES, ...NETWORK_DIRS]) add(rel);
  const settings = Object.fromEntries(Object.entries(settingsHere(home)).filter(([k]) => (CARRIED_SETTINGS as readonly string[]).includes(k)));
  const set = readJson(entryPath(home, 'device-set.json')) as { roster?: unknown } | undefined;
  const roster = DeviceRoster.safeParse(set?.roster);
  return { files, settings, ...(roster.success ? { roster: roster.data } : {}), savedAt: now };
}

export class AccountEngine {
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly hooks: AccountHooks) {}

  status(): AccountStatus {
    const { home } = this.hooks;
    const list = listAccounts(home);
    const signedIn = accountInPlace(home);
    const me = signedIn ? this.hooks.you.current().peerId : undefined;
    const mine = list.accounts.find((a) => a.peerId === me);
    const name = signedIn ? (this.name() ?? mine?.name) : undefined;
    return {
      signedIn,
      ...(me ? { peerId: me } : {}),
      ...(name ? { name } : {}),
      ...(mine?.saved ? { saved: mine.saved } : {}),
      accounts: list.accounts.map((a) => ({ peerId: a.peerId, name: a.name, lastUsed: a.lastUsed, ...(a.saved ? { saved: a.saved } : {}), active: a.peerId === me })),
    };
  }

  /** An account file of you, as bytes (the caller writes them where you chose). Signed in only. */
  save(passphrase?: string): Buffer {
    const { home } = this.hooks;
    if (!accountInPlace(home)) throw new Error('Sign in first: there is no account here to save.');
    const me = identityInPlace(home);
    const name = this.name() ?? 'Beluga';
    const bytes = writeAccountFile(accountContentsHere(home), { name, ...(passphrase ? { passphrase } : {}), ...(this.hooks.scrypt ? { scrypt: this.hooks.scrypt } : {}) });
    // Remembered here, so the list knows a file was saved (and, existing now, a restart signed out stays signed out).
    if (!listAccounts(home).accounts.some((a) => a.peerId === me.peerId)) {
      rememberAccount(home, { peerId: me.peerId, name });
      setActiveAccount(home, me.peerId);
    }
    markSaved(home, me.peerId);
    this.hooks.onChange?.();
    return bytes;
  }

  signOut(): Promise<AccountStatus> {
    return this.queue(() => this.doSignOut());
  }

  signIn(from: SignIn): Promise<SignedIn> {
    return this.queue(() => this.doSignIn(from));
  }

  /** Sign out of the account here and into `peerId`; if that fails, back into the one before. */
  switchTo(peerId: string): Promise<SignedIn> {
    return this.queue(async () => {
      const before = accountInPlace(this.hooks.home) ? this.hooks.you.current().peerId : undefined;
      if (before === peerId) return { ...this.status(), from: 'already' as const };
      if (!isParked(this.hooks.home, peerId)) throw new Error('That account is not kept on this device.');
      await this.doSignOut();
      try {
        return await this.doSignIn({ peerId });
      } catch (err) {
        if (before) await this.doSignIn({ peerId: before }).catch((e: unknown) => this.hooks.log?.(`account: couldn't sign back in: ${words(e)}`));
        throw err;
      }
    });
  }

  /** Forget an account kept on this device (not the one signed in). */
  forget(peerId: string): AccountStatus {
    if (accountInPlace(this.hooks.home) && this.hooks.you.current().peerId === peerId) throw new Error('Sign out of this account before forgetting it.');
    forgetAccount(this.hooks.home, peerId);
    this.hooks.onChange?.();
    return this.status();
  }

  // ---- the steps

  private async doSignOut(): Promise<AccountStatus> {
    const { home, you } = this.hooks;
    if (!accountInPlace(home)) return this.status();
    const me = you.current();
    const name = this.name() ?? listAccounts(home).accounts.find((a) => a.peerId === me.peerId)?.name ?? 'Beluga';
    await this.hooks.stopAccount();
    try {
      parkAccount(home, { peerId: me.peerId, name });
    } catch (err) {
      // Still you: everything back on as it was.
      await this.hooks.startAccount().catch((e: unknown) => this.hooks.log?.(`account: didn't start again: ${words(e)}`));
      throw err;
    }
    // Nobody's key: whatever still reads `you` (a room joined before) is no longer the account.
    you.swap(generateIdentity());
    this.hooks.log?.('account: signed out');
    this.hooks.onChange?.();
    return this.status();
  }

  private async doSignIn(from: SignIn): Promise<SignedIn> {
    const { home, you } = this.hooks;
    let peerId: string;
    let source: SignedIn['from'] = 'kept';
    if ('file' in from) {
      // Read and checked whole before anything here changes: a changed file is refused here.
      const opened = readAccountFile(from.file, from.passphrase);
      peerId = opened.identity.peerId;
      if (accountInPlace(home) && you.current().peerId === peerId) return { ...this.status(), from: 'already' };
      if (accountInPlace(home)) throw new Error('Another account is signed in here. Sign out first, or switch.');
      if (!isParked(home, peerId)) {
        importParked(home, {
          info: { peerId, name: opened.summary.name },
          files: opened.files,
          carried: opened.settings as Record<string, unknown>,
          ...(opened.roster ? { extra: [{ path: 'device-set.json', data: new Uint8Array(Buffer.from(JSON.stringify({ v: 1, roster: opened.roster, forgotten: opened.roster.forgotten }))) }] } : {}),
        });
        source = 'file';
      }
    } else {
      peerId = from.peerId;
      if (accountInPlace(home) && you.current().peerId === peerId) return { ...this.status(), from: 'already' };
      if (accountInPlace(home)) throw new Error('Another account is signed in here. Sign out first, or switch.');
    }
    restoreAccount(home, peerId);
    const identity = identityInPlace(home);
    you.swap(identity);
    setActiveAccount(home, identity.peerId);
    await this.hooks.startAccount().catch((err: unknown) => this.hooks.log?.(`account: signed in, but the network didn't start: ${words(err)}`));
    this.hooks.log?.('account: signed in');
    this.hooks.onChange?.();
    return { ...this.status(), from: source };
  }

  private name(): string | undefined {
    const n = this.hooks.name?.();
    return n?.trim() ? n.trim().slice(0, 200) : undefined;
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work);
    this.turn = next.catch(() => undefined);
    return next;
  }
}

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// ---- the daemon's one engine, for the handlers

const engines = new WeakMap<object, AccountEngine>();

export function attachAccount(session: object, engine: AccountEngine): void {
  engines.set(session, engine);
}

/** Signed out on this daemon right now (false where no engine runs: tests, the terminal's own network). */
export function signedOutNow(session: object): boolean {
  const engine = engines.get(session);
  return engine !== undefined && !engine.status().signedIn;
}

export function accountOf(session: object): AccountEngine {
  const engine = engines.get(session);
  if (!engine) throw new Error('Only the Beluga app (its daemon) keeps accounts.');
  return engine;
}

