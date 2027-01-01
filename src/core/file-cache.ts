import { statSync } from 'node:fs';

/** Changed this recently, a file can change again within the same tick of its disk's clock: it's read again. */
const FRESH_MS = 2_000;

/**
 * What small files hold, read again only once they change on the disk. Asking costs one stat. The value
 * is shared by all who ask: never change it. Throws what the stat or `read` throws, and keeps nothing then.
 */
export class FileCache<T> {
  private readonly kept = new Map<string, { readonly stamp: string; readonly value: T }>();

  constructor(
    private readonly max: number,
    private readonly now: () => number = Date.now,
  ) {}

  of(file: string, read: (size: number) => T): T {
    const st = statSync(file);
    const stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
    const had = this.kept.get(file);
    if (had?.stamp === stamp) return had.value;
    this.kept.delete(file);
    const value = read(st.size);
    if (this.now() - Math.max(st.mtimeMs, st.ctimeMs) < FRESH_MS) return value;
    if (this.kept.size >= this.max) this.kept.delete(this.kept.keys().next().value!);
    this.kept.set(file, { stamp, value });
    return value;
  }
}
