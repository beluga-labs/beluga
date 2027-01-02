import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { belugaHome } from '../core/home.js';

/**
 * The password a browser needs besides its join link (docs/security.md, Web access). Only a slow,
 * salted hash of it is kept (scrypt), in ~/.beluga/web-password.json (0600). Hashing is what an
 * attacker could make the daemon spend memory on, so nothing here runs for a stranger: web-join.ts asks
 * only for a browser with a good link, or one let in before. One hash runs at a time.
 */

export const webPasswordPath = (): string => path.join(belugaHome(), 'web-password.json');

export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 200;
const MIN_DIFFERENT = 5;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
/** Checks that may wait behind the one that runs: more are told to try again. */
const MAX_WAITING = 4;

export interface ScryptCost {
  readonly N: number;
  readonly r: number;
  readonly p: number;
}
/** About 130 MB and a few hundred ms a guess. */
export const SCRYPT_COST: ScryptCost = { N: 2 ** 17, r: 8, p: 1 };

const Stored = z.object({
  v: z.literal(1),
  N: z.number().int().min(2).max(2 ** 20),
  r: z.number().int().min(1).max(32),
  p: z.number().int().min(1).max(16),
  salt: z.string().regex(/^[a-f0-9]{32}$/),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  setAt: z.number(),
});
type Stored = z.infer<typeof Stored>;

/** Said by every list of the most used passwords; compared without case or spaces. */
const COMMON = new Set(['1234567890', '0123456789', '12345678910', '123456789a', 'password123', 'password1234', 'password12345', 'passw0rd123', 'qwertyuiop', 'qwerty12345', 'qwerty123456', '1q2w3e4r5t', '1q2w3e4r5t6y', '1qaz2wsx3edc', 'zaq12wsxcde3', 'iloveyou123', 'letmein123', 'welcome123', 'welcome1234', 'administrator', 'changeme123', 'football123', 'baseball123', 'sunshine123', 'princess123', 'superman123', 'belugabeluga', 'beluga12345', 'beluga123456', 'abcdefghij', 'abcdefghijk', 'asdfghjkl123', 'q1w2e3r4t5', 'abc1234567', 'abcd123456']);

/** The same password however a keyboard composes its accents, or ends it (phones add a space). */
const normal = (password: string): string => password.normalize('NFKC').trim();

/** Why this can't be the password, or undefined when it can. */
export function passwordProblem(password: string): string | undefined {
  const p = normal(password);
  const letters = [...p];
  if (letters.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (p.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters.`;
  if (new Set(letters).size < MIN_DIFFERENT) return 'Use more different characters.';
  if (COMMON.has(p.toLowerCase().replace(/\s+/g, ''))) return 'This password is on every list of common ones. Pick another.';
  return undefined;
}

/** No 0/O, 1/l/i: it is read from one screen and typed on another. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** A strong one to take: "k7pq-m2xw-9htr-c4vn" (16 random characters, about 79 bits). */
export const suggestPassword = (): string => Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]!).join('')).join('-');

/** Too many checks at once: nothing was checked, and nothing counted. */
export class PasswordBusy extends Error {
  constructor() {
    super('Beluga is checking other passwords. Try again in a moment.');
  }
}

function derive(password: string, salt: Buffer, cost: ScryptCost): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Node's default limit (32 MB) is below what this cost needs: 128 * N * r, and some room.
    scrypt(normal(password), salt, KEY_BYTES, { ...cost, maxmem: 128 * cost.N * cost.r * cost.p + 32 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export interface WebPasswordOptions {
  readonly file?: string;
  readonly now?: () => number;
  /** Tests use a cheap one. */
  readonly cost?: ScryptCost;
}

export class WebPassword {
  private readonly file: string;
  private readonly now: () => number;
  private readonly cost: ScryptCost;
  /** 'broken': the file is there and can't be read. A password is needed and none fits, until a new one is set. */
  private stored: Stored | 'broken' | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  constructor(opts: WebPasswordOptions = {}) {
    this.file = opts.file ?? webPasswordPath();
    this.now = opts.now ?? Date.now;
    this.cost = opts.cost ?? SCRYPT_COST;
    this.stored = this.load();
  }

  /** A browser needs a password now. */
  get isSet(): boolean {
    return this.stored !== undefined;
  }

  get setAt(): number | undefined {
    return this.stored && this.stored !== 'broken' ? this.stored.setAt : undefined;
  }

  /** So many checks wait that another is refused: asked before a try is counted. */
  get busy(): boolean {
    return this.waiting > MAX_WAITING;
  }

  /** Whether this is the password. Throws PasswordBusy when too many wait. */
  async verify(password: string): Promise<boolean> {
    if (this.busy) throw new PasswordBusy();
    const stored = this.stored;
    if (!stored || stored === 'broken' || password.length > MAX_PASSWORD * 2) return false;
    const key = await this.queued(() => derive(password, Buffer.from(stored.salt, 'hex'), stored));
    // Changed meanwhile: the old one no longer opens anything.
    return timingSafeEqual(key, Buffer.from(stored.hash, 'hex')) && this.stored === stored;
  }

  /** Set or change it; a plain error when it's too weak. */
  async set(password: string): Promise<void> {
    const problem = passwordProblem(password);
    if (problem) throw new Error(problem);
    const salt = randomBytes(SALT_BYTES);
    const key = await this.queued(() => derive(password, salt, this.cost));
    const stored: Stored = { v: 1, ...this.cost, salt: salt.toString('hex'), hash: key.toString('hex'), setAt: this.now() };
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(stored, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.stored = stored;
  }

  clear(): void {
    rmSync(this.file, { force: true });
    this.stored = undefined;
  }

  private async queued<T>(work: () => Promise<T>): Promise<T> {
    this.waiting++;
    const turn = this.tail.then(work);
    this.tail = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      this.waiting--;
    }
  }

  private load(): Stored | 'broken' | undefined {
    if (!existsSync(this.file)) return undefined;
    try {
      const parsed = Stored.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data : 'broken';
    } catch {
      return 'broken';
    }
  }
}
