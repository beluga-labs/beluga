/**
 * What you do comes first. While you type, what agents, teammates and syncs change is gathered for a
 * tenth of a second and drawn once, so a key never waits behind a run of redraws. Your own steps (another page, a
 * dialog, a click, Return) are drawn in the next frame, as always, with all that came before them.
 */

/** This soon after a key you are typing. */
const TYPING_MS = 200;
/** The longest a change waits to be drawn while you type. */
export const GATHER_MS = 100;

/** Keys that do something rather than write: what follows them shows at once. */
const ACTS: ReadonlySet<string> = new Set(['Enter', 'Escape', 'Tab']);

interface Key {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}

export class InputFirst {
  private typedAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** A key went down; `writes`: in a text field. */
  key(e: Key, writes: boolean): void {
    this.typedAt = writes && !ACTS.has(e.key) && !e.metaKey && !e.ctrlKey ? this.now() : Number.NEGATIVE_INFINITY;
  }

  /** A click: what follows it shows at once. */
  press(): void {
    this.typedAt = Number.NEGATIVE_INFINITY;
  }

  /** How long a change that isn't yours waits before it's drawn; 0: the next frame. */
  wait(): number {
    return this.now() - this.typedAt < TYPING_MS ? GATHER_MS : 0;
  }
}

const isField = (el: EventTarget | null): boolean => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || (el instanceof HTMLElement && el.isContentEditable);

let input: InputFirst | undefined;

/** This window's keys and clicks, heard from the first ask on. */
export function inputFirst(): InputFirst {
  if (input) return input;
  const made = (input = new InputFirst());
  window.addEventListener('keydown', (e) => made.key(e, isField(e.target)), true);
  window.addEventListener('pointerdown', () => made.press(), true);
  return made;
}
