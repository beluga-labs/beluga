import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { withLock, withLockNow } from './file-lock.js';

/**
 * Beluga's own sign-ins to MCP servers, in one file only you can read (~/.beluga/mcp-sign-ins.json).
 * No agent may read it (core/shares.ts, agent/policy.ts). Claude's and Codex's own sign-ins stay theirs.
 */
export const SIGN_IN_FILE = 'mcp-sign-ins.json';

const Client = z.looseObject({ client_id: z.string(), client_secret: z.string().optional(), issuer: z.string().optional() });
const Tokens = z.looseObject({ access_token: z.string(), token_type: z.string(), refresh_token: z.string().optional(), scope: z.string().optional() });

export const Account = z.object({
  id: z.string(),
  /** The server's address, as webAddress writes it. */
  url: z.string(),
  /** What the owner calls it. */
  name: z.string(),
  client: Client,
  /** None: the server refused the last ones, so it needs a sign-in again. */
  tokens: Tokens.optional(),
  /** When the access token ends, if the server said. */
  expiresAt: z.number().optional(),
  /** Where the tokens come from, so a refresh needs no new discovery. */
  issuer: z.object({ url: z.string(), metadata: z.looseObject({}).optional(), resource: z.string().optional() }),
  added: z.number(),
});
export type Account = z.infer<typeof Account>;
const File = z.object({ v: z.literal(1), accounts: z.array(Account) });

/** Another Beluga holds the file only to rewrite it: a moment. */
const EDIT_WAIT_MS = 5_000;

/** Two Belugas may use the file at once: it's read again when it changed, and each edit is made on what it holds by then. */
export class SignInFile {
  private list: readonly Account[] = [];
  private seen?: string;

  constructor(private readonly file: string) {}

  accounts(): readonly Account[] {
    const now = versionOf(this.file);
    if (now !== this.seen) {
      this.list = now === undefined ? [] : read(this.file);
      this.seen = now;
    }
    return this.list;
  }

  /** Change the accounts, atomically, readable only by you. `change` gets them as they are now. */
  edit(change: (list: readonly Account[]) => readonly Account[]): void {
    withLockNow(`${this.file}.lock`, EDIT_WAIT_MS, () => {
      this.seen = undefined;
      const before = this.accounts();
      const after = change(before);
      if (after === before) return;
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ v: 1, accounts: after }, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, this.file);
      this.list = after;
      this.seen = versionOf(this.file);
    });
  }

  /** The only one, in any Beluga, that spends this account's refresh token now. */
  alone<T>(id: string, waitMs: number, work: () => Promise<T>): Promise<T> {
    return withLock(`${this.file}.${id}.lock`, waitMs, work);
  }
}

function versionOf(file: string): string | undefined {
  try {
    const { ino, mtimeNs, size } = statSync(file, { bigint: true });
    return `${ino} ${mtimeNs} ${size}`;
  } catch {
    return undefined;
  }
}

function read(file: string): readonly Account[] {
  try {
    const parsed = File.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data.accounts : [];
  } catch {
    return [];
  }
}
