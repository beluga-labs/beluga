import { randomUUID } from 'node:crypto';

/**
 * What each browser page asked and was answered, so that a page whose link dropped in the middle can ask again and
 * nothing runs twice (docs/web.md, "Coming back"). A page has an id of its own that only it knows, and it counts only
 * together with the browser session it came in with: another browser naming it gets a page of its own.
 */

/** How long a page that left is remembered. */
export const SCREEN_KEPT_MS = 10 * 60_000;
/** Answers kept for one page until it says it has them: how long together. */
export const ANSWER_CHARS = 8 * 1024 * 1024;
const MAX_SCREENS = 64;

/** The answer went (too much to keep), but that it ran is still known. */
const DROPPED = Symbol('dropped');
type Kept = Promise<string> | typeof DROPPED;

export class ScreenCalls {
  private readonly calls = new Map<string, Kept>();
  private readonly sizes = new Map<string, number>();
  private chars = 0;

  constructor(private readonly maxChars = ANSWER_CHARS) {}

  /**
   * The answer to call `id`: run now, or the one it already has (also while it still runs). `gone`: what to say when
   * it ran and its answer wasn't kept.
   */
  answer(id: string, run: () => Promise<string>, gone: () => string): Promise<string> {
    const before = this.calls.get(id);
    if (before === DROPPED) return Promise.resolve(gone());
    if (before) return before;
    const answer = run();
    this.calls.set(id, answer);
    answer.then(
      (text) => {
        if (this.calls.get(id) !== answer) return;
        this.sizes.set(id, text.length);
        this.chars += text.length;
        for (const [old, size] of this.sizes) {
          if (this.chars <= this.maxChars) break;
          this.sizes.delete(old);
          this.chars -= size;
          this.calls.set(old, DROPPED);
        }
      },
      () => undefined,
    );
    return answer;
  }

  /** The page has the answers to every call before this one. */
  done(before: number): void {
    for (const id of this.calls.keys()) {
      // They were made in order, so the first that isn't done ends it.
      if (!(Number(id) < before)) return;
      this.calls.delete(id);
      this.chars -= this.sizes.get(id) ?? 0;
      this.sizes.delete(id);
    }
  }

  get size(): number {
    return this.calls.size;
  }
}

interface Page {
  /** Named by the page when it comes back: only then are its calls from before known here. */
  readonly id: string;
  readonly calls: ScreenCalls;
  /** Cuts the socket it has now. */
  cut: () => void;
  timer?: ReturnType<typeof setTimeout>;
}

/** The pages there are, and for a while the ones that left. */
export class Screens {
  private readonly pages = new Map<string, Page>();

  constructor(private readonly keptMs = SCREEN_KEPT_MS) {}

  /** Whether anyone is here, or may come back. */
  get any(): boolean {
    return this.pages.size > 0;
  }

  /**
   * A page's socket said hello. `known`: what it asked before is known, which is so only when this is the same record it
   * was told of (`told`): one that was forgotten and made again while its welcome got lost has none of its calls. Its
   * socket from before is cut (it may not have noticed yet that it dropped).
   */
  join(session: string, screen: string, cut: () => void, told?: string): { readonly id: string; readonly calls: ScreenCalls; readonly known: boolean; readonly leave: () => void } {
    const key = JSON.stringify([session, screen]);
    const before = this.pages.get(key);
    const page: Page = { id: before?.id ?? randomUUID(), calls: before?.calls ?? new ScreenCalls(), cut };
    clearTimeout(before?.timer);
    this.pages.delete(key);
    this.pages.set(key, page);
    before?.cut();
    for (const [old, p] of this.pages) {
      if (this.pages.size <= MAX_SCREENS) break;
      if (p.timer) this.forget(old);
    }
    const leave = (): void => {
      // Another socket of the same page took over.
      if (this.pages.get(key) !== page) return;
      page.cut = () => undefined;
      page.timer = setTimeout(() => this.forget(key), this.keptMs);
      page.timer.unref?.();
    };
    return { id: page.id, calls: page.calls, known: before !== undefined && told === before.id, leave };
  }

  clear(): void {
    for (const key of [...this.pages.keys()]) this.forget(key);
  }

  private forget(key: string): void {
    clearTimeout(this.pages.get(key)?.timer);
    this.pages.delete(key);
  }
}
