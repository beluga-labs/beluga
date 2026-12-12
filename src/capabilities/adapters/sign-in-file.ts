import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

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

export class SignInFile {
  private list: readonly Account[];

  constructor(private readonly file: string) {
    this.list = read(file);
  }

  accounts(): readonly Account[] {
    return this.list;
  }

  /** Save atomically, readable only by you. */
  save(list: readonly Account[]): void {
    this.list = list;
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ v: 1, accounts: list }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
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
