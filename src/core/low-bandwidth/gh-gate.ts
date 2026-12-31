/**
 * Every call of the GitHub CLI Beluga makes goes through here. In low-bandwidth mode they go one at a
 * time, what you asked for ahead of what only looks. Else each goes at once.
 */
export interface GhGateOptions {
  readonly single: () => boolean;
  /** A call got no answer from GitHub in time. */
  readonly noAnswer: () => void;
}

/** A gh call's failure; `timedOut`: it was stopped for taking too long. */
export class GhError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
  ) {
    super(message);
  }
}

const NO_ANSWER = /\b(ECONNRESET|ETIMEDOUT|i\/o timeout|TLS handshake timeout|connection reset|Client\.Timeout|context deadline exceeded)\b/i;

export class GhGate {
  private options: GhGateOptions | undefined;
  private running = 0;
  private readonly line: Array<{ readonly change: boolean; readonly go: () => void }> = [];

  configure(options: GhGateOptions | undefined): void {
    this.options = options;
    this.next();
  }

  async run(args: readonly string[], call: () => Promise<string>): Promise<string> {
    // Reads the saved sign-in: it never reaches GitHub.
    if (args[0] === 'auth' && args[1] === 'token') return call();
    if (this.options?.single() && this.running > 0) await this.turn(changesGitHub(args));
    this.running++;
    try {
      return await call();
    } catch (err) {
      if ((err instanceof GhError && err.timedOut) || NO_ANSWER.test(err instanceof Error ? err.message : String(err))) this.options?.noAnswer();
      throw err;
    } finally {
      this.running--;
      this.next();
    }
  }

  private turn(change: boolean): Promise<void> {
    return new Promise((go) => {
      const at = change ? this.line.findIndex((w) => !w.change) : -1;
      this.line.splice(at < 0 ? this.line.length : at, 0, { change, go });
    });
  }

  private next(): void {
    if (!this.options?.single()) {
      for (const w of this.line.splice(0)) w.go();
      return;
    }
    if (this.running === 0) this.line.shift()?.go();
  }
}

/** This computer's one gate. */
export const ghGate = new GhGate();

const CHANGES: Readonly<Record<string, ReadonlySet<string>>> = {
  pr: new Set(['create', 'merge', 'ready', 'update-branch', 'review', 'comment', 'close', 'edit']),
  run: new Set(['rerun', 'cancel']),
  repo: new Set(['create', 'fork', 'sync']),
};

/** Whether a call changes something on GitHub (so someone waits for it), or only looks. */
export function changesGitHub(args: readonly string[]): boolean {
  const [command = '', sub = ''] = args;
  if (command !== 'api') return CHANGES[command]?.has(sub) ?? false;
  const method = args[args.findIndex((a) => a === '-X' || a === '--method') + 1];
  return (args.some((a) => a === '-X' || a === '--method') && method !== 'GET') || args.some((a) => /^query=\s*mutation\b/.test(a));
}
