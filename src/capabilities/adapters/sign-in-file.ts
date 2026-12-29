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
  /** Counts its tokens: one more with each sign-in and each refresh. On two of your computers the higher one is the newer (device-sync.ts). */
  rev: z.number().int().min(0).default(0),
  /** The computer of yours that made these tokens. */
  by: z.string().max(64).optional(),
  /** The computer of yours you signed in on. */
  from: z.string().max(64).optional(),
  /** When you gave it its name. */
  renamed: z.number().optional(),
});
export type Account = z.infer<typeof Account>;
const File = z.object({ v: z.literal(1), accounts: z.array(z.unknown()), gone: z.array(z.string().max(64)).default([]) });
/** Accounts signed out that are remembered, so another computer of yours doesn't bring one back. */
const GONE_MAX = 500;

/** What the file holds. `odd`: entries this Beluga can't read, as a newer one wrote them: kept as they are. */
interface Held {
  readonly accounts: readonly Account[];
  readonly odd: readonly unknown[];
  readonly gone: readonly string[];
}
const NONE: Held = { accounts: [], odd: [], gone: [] };

/** Another Beluga holds the file only to rewrite it: a moment. */
const EDIT_WAIT_MS = 5_000;

/** Two Belugas may use the file at once: it's read again when it changed, and each edit is made on what it holds by then. */
export class SignInFile {
  private held: Held | undefined = NONE;
  private seen?: string;

  constructor(private readonly file: string) {}

  accounts(): readonly Account[] {
    return this.now()?.accounts ?? [];
  }

  /** The ids of accounts signed out for good. */
  gone(): readonly string[] {
    return this.now()?.gone ?? [];
  }

  private now(): Held | undefined {
    const now = versionOf(this.file);
    if (now !== this.seen) {
      this.held = now === undefined ? NONE : read(this.file);
      this.seen = now;
    }
    return this.held;
  }

  /** Change the accounts, atomically, readable only by you. `change` gets them as they are now. One it leaves out is signed out for good, unless `keepsOpen`. */
  edit(change: (list: readonly Account[]) => readonly Account[], signedOut: readonly string[] = [], keepsOpen = false): void {
    withLockNow(`${this.file}.lock`, EDIT_WAIT_MS, () => {
      this.seen = undefined;
      const before = this.accounts();
      if (!this.held) throw new Error(`Beluga can’t read its sign-ins (${this.file}), so it changes nothing there. Move that file away to start again.`);
      const { odd, gone: had } = this.held;
      const after = change(before);
      const left = keepsOpen ? [] : before.filter((a) => !after.some((b) => b.id === a.id)).map((a) => a.id);
      const more = [...new Set([...left, ...signedOut])].filter((id) => !had.includes(id));
      if (after === before && !more.length) return;
      const gone = [...had, ...more].slice(-GONE_MAX);
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ v: 1, accounts: [...after, ...odd], gone }, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, this.file);
      this.held = { accounts: after, odd, gone };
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

/** Undefined: there is something, and it can't be read. It must not be written over. */
function read(file: string): Held | undefined {
  try {
    const parsed = File.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success) return undefined;
    const each = parsed.data.accounts.map((raw) => ({ raw, account: Account.safeParse(raw).data }));
    return { accounts: each.flatMap((e) => (e.account ? [e.account] : [])), odd: each.flatMap((e) => (e.account ? [] : [e.raw])), gone: parsed.data.gone };
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? NONE : undefined;
  }
}
