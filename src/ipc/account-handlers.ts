import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { accountOf } from '../account/engine.js';
import type { Session } from '../core/session.js';
import type { Args, Method } from './api.js';

/** What each `account.*` method does (see account-api.ts). A passphrase is passed on, never kept or logged. */

type AccountMethod = Extract<Method, `account.${string}`>;
type AccountHandlers = { readonly [M in AccountMethod]: (s: Session, ...args: Args<M>) => unknown };

/** An account file is a few MB at most in practice; the account file's own caps stop the rest. */
const MAX_READ_BYTES = 2 * 1024 * 1024 * 1024 + 64 * 1024 * 1024;

function absolute(file: string): string {
  if (!path.isAbsolute(file)) throw new Error('Choose where the account file is with its full path.');
  return path.normalize(file);
}

/** Written whole or not at all, readable only by you. */
function writeWhole(file: string, bytes: Buffer): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function readAccountBytes(file: string): Buffer {
  const st = statSync(file, { throwIfNoEntry: false });
  if (!st?.isFile()) throw new Error('There is no account file there.');
  if (st.size > MAX_READ_BYTES) throw new Error('That file is too big to be an account file.');
  return readFileSync(file);
}

export const ACCOUNT_HANDLERS: AccountHandlers = {
  'account.status': (s) => accountOf(s).status(),
  'account.save': (s, file, passphrase) => {
    const where = absolute(file);
    writeWhole(where, accountOf(s).save(passphrase));
    return { path: where, status: accountOf(s).status() };
  },
  'account.signOut': (s) => accountOf(s).signOut(),
  'account.signIn': (s, from) => accountOf(s).signIn('peerId' in from ? { peerId: from.peerId } : { file: readAccountBytes(absolute(from.path)), ...(from.passphrase ? { passphrase: from.passphrase } : {}) }),
  'account.switch': (s, peerId) => accountOf(s).switchTo(peerId),
  'account.forget': (s, peerId) => accountOf(s).forget(peerId),
};
