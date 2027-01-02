/**
 * The last actions, as they went out, for a browser that dropped and comes back (docs/web.md, "Coming back"):
 * it says the last one it has and gets the ones after it, instead of the whole state again. Only for screens that
 * are sent every action as it is: a computer's or a factory member's screen is sent a changed one, and never this.
 */

/** A busy Beluga does about 100 actions in half a minute, so this is a good half hour of them. */
export const LOG_ACTIONS = 5000;
/** Streaming answers make long ones: about the size of a few snapshots, which is where a snapshot is the better answer anyway. */
export const LOG_CHARS = 8 * 1024 * 1024;

interface Entry {
  readonly seq: number;
  /** Its frame, encoded (the very text the screens got). */
  readonly text: string;
}

export class ActionLog {
  private entries: Entry[] = [];
  /** Where the log starts in `entries`: the ones before it are dropped in one go now and then, not one by one. */
  private from = 0;
  private chars = 0;

  constructor(
    private readonly maxActions = LOG_ACTIONS,
    private readonly maxChars = LOG_CHARS,
  ) {}

  push(seq: number, text: string): void {
    const last = this.entries.at(-1);
    // One was left out (nobody was there to come back): what's before the gap is no use.
    if (last && last.seq !== seq - 1) this.clear();
    this.entries.push({ seq, text });
    this.chars += text.length;
    while (this.size > this.maxActions || (this.chars > this.maxChars && this.size > 0)) this.chars -= this.entries[this.from++]!.text.length;
    if (this.from > 1024 && this.from > this.entries.length / 2) {
      this.entries = this.entries.slice(this.from);
      this.from = 0;
    }
  }

  get size(): number {
    return this.entries.length - this.from;
  }

  clear(): void {
    this.entries = [];
    this.from = 0;
    this.chars = 0;
  }

  /**
   * The frames after `seq` up to `now` (the last action there was), or undefined when they aren't all here, or are
   * longer than `limit` together.
   */
  since(seq: number, now: number, limit: number): readonly string[] | undefined {
    if (seq === now) return [];
    const first = this.entries[this.from];
    if (!first || seq > now || first.seq > seq + 1 || this.entries.at(-1)!.seq !== now) return undefined;
    const missed = this.entries.slice(this.from + (seq + 1 - first.seq)).map((e) => e.text);
    return missed.reduce((n, t) => n + t.length, 0) > limit ? undefined : missed;
  }
}
