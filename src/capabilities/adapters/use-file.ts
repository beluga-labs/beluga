import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { CapabilityUse } from '../domain/use.js';
import type { UseLog } from '../ports/use-log.js';

/**
 * ~/.beluga/capability-uses.jsonl: one line per use (a call's later line replaces its earlier one),
 * readable only by you, never sent anywhere. Past its size limit the oldest uses go, and the first
 * line says from when it's whole, so an import doesn't bring them back.
 */

/** About 30,000 uses. */
export const USES_MAX_BYTES = 8 * 1024 * 1024;
/** What's left after it's cut, so it isn't cut again at the next line. */
const KEEP = 0.75;
const FLUSH_MS = 1_000;

const UseSchema = z.strictObject({
  call: z.string().max(400),
  capability: z.string().max(300),
  kind: z.enum(['mcp', 'skill', 'beluga']),
  server: z.string().max(100).optional(),
  name: z.string().max(128),
  runtime: z.string().max(100),
  project: z.string().max(4096).optional(),
  at: z.number(),
  ms: z.number().min(0).optional(),
  size: z.number().min(0).optional(),
  error: z.literal(true).optional(),
  ended: z.literal(true).optional(),
});
const LeftOut = z.strictObject({ leftOut: z.string().max(400), at: z.number() });
const Head = z.object({ v: z.literal(1), from: z.number() });

export interface UseFileOptions {
  /** null: only in memory (the demo, tests). */
  readonly file: string | null;
  readonly maxBytes?: number;
  readonly flushMs?: number;
  readonly now?: () => number;
}

export class UseFile implements UseLog {
  from = 0;
  private readonly uses = new Map<string, CapabilityUse>();
  /** Calls that aren't yours: when each was seen, so old ones go with the uses of their time. */
  private readonly left = new Map<string, number>();
  private waiting: string[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private bytes = 0;

  constructor(private readonly opts: UseFileOptions) {
    if (opts.file !== null) this.load(opts.file);
  }

  put(use: CapabilityUse): boolean {
    if (use.at < this.from || this.left.has(use.call)) return false;
    const had = this.uses.get(use.call);
    if (had && (had.ended || !use.ended)) return false;
    // The line is what the schema allows and nothing more, whatever a caller hands in.
    const parsed = UseSchema.safeParse(use);
    if (!parsed.success) return false;
    this.uses.set(use.call, parsed.data);
    this.write(parsed.data);
    return true;
  }

  leaveOut(call: string): void {
    if (this.left.has(call)) return;
    const at = (this.opts.now ?? Date.now)();
    this.left.set(call, at);
    this.uses.delete(call);
    this.write({ leftOut: call, at });
  }

  get(call: string): CapabilityUse | undefined {
    return this.uses.get(call);
  }

  all(): readonly CapabilityUse[] {
    return [...this.uses.values()];
  }

  flush(): boolean {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { file } = this.opts;
    if (file === null || !this.waiting.length) return true;
    const text = this.waiting.map((l) => `${l}\n`).join('');
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const size = this.bytes + Buffer.byteLength(text);
      if (!this.bytes || size > (this.opts.maxBytes ?? USES_MAX_BYTES)) this.rewrite(file);
      else {
        appendFileSync(file, text, { mode: 0o600 });
        this.bytes = size;
      }
      this.waiting = [];
      return true;
    } catch {
      // A full disk or a locked folder: kept in memory, written with the next use.
      return false;
    }
  }

  private write(line: object): void {
    if (this.opts.file === null) return;
    this.waiting.push(JSON.stringify(line));
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), this.opts.flushMs ?? FLUSH_MS);
    this.timer.unref?.();
  }

  /** The whole file again, newest uses first until it's full; the rest is dropped here too. */
  private rewrite(file: string): void {
    const max = this.opts.maxBytes ?? USES_MAX_BYTES;
    const lines = [...[...this.uses.values()].map((u) => ({ at: u.at, line: JSON.stringify(u) })), ...[...this.left].map(([leftOut, at]) => ({ at, line: JSON.stringify({ leftOut, at }) }))].sort((a, b) => a.at - b.at);
    const total = lines.reduce((n, l) => n + Buffer.byteLength(l.line) + 1, 0);
    let over = total > max ? total - max * KEEP : 0;
    let from = this.from;
    let first = 0;
    for (; over > 0 && first < lines.length; first++) {
      over -= Buffer.byteLength(lines[first]!.line) + 1;
      from = lines[first]!.at + 1;
    }
    const kept = lines.slice(first).filter((l) => l.at >= from);
    const text = [JSON.stringify({ v: 1, from }), ...kept.map((l) => l.line)].map((l) => `${l}\n`).join('');
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, file);
    this.bytes = Buffer.byteLength(text);
    this.from = from;
    for (const [call, u] of this.uses) if (u.at < from) this.uses.delete(call);
    for (const [call, at] of this.left) if (at < from) this.left.delete(call);
  }

  private load(file: string): void {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
      this.bytes = statSync(file).size;
    } catch {
      return;
    }
    try {
      chmodSync(file, 0o600);
    } catch {
      // Not ours to change: read all the same.
    }
    // Cut mid-line (the computer went off while writing): the next line must start on its own.
    if (text && !text.endsWith('\n')) this.bytes = 0;
    for (const line of text.split('\n')) {
      if (!line) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        continue;
      }
      const use = UseSchema.safeParse(raw);
      if (use.success) {
        if (!this.left.has(use.data.call)) this.uses.set(use.data.call, use.data);
        continue;
      }
      const left = LeftOut.safeParse(raw);
      if (left.success) {
        this.left.set(left.data.leftOut, left.data.at);
        this.uses.delete(left.data.leftOut);
        continue;
      }
      const head = Head.safeParse(raw);
      if (head.success) this.from = head.data.from;
    }
  }
}
