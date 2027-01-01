import { reducedMotion } from '../lib/reduced-motion.js';

/**
 * A picture whose file is gone leaves the answer: it fades back out of the page while its row closes
 * over it, and what's below glides up into the room it had. Several leave as one movement, each a
 * beat after the one above it. The row it was in is `[data-pictures]`; once empty, CSS hides it.
 */

/** Pictures found missing within this long leave together. */
const GATHER_MS = 60;
/** Each picture follows the one before it by this much, up to a limit (twenty don't take all day). */
const STEP_MS = 70;
const MAX_STEPS = 6;
/** The picture is already fading when its room starts to close. */
const LEAD_MS = 110;
const FADE: KeyframeAnimationOptions = { duration: 340, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'both' };
/** Starts softly and settles slowly: the text below is moved, it doesn't jump. */
const CLOSE: KeyframeAnimationOptions = { duration: 560, easing: 'cubic-bezier(0.5, 0, 0.1, 1)', fill: 'both' };

interface Leaver {
  readonly el: HTMLElement;
  /** Take it out of the page (drawn at once, before the row's animation lets go). */
  readonly done: () => void;
}

const waiting = new Map<HTMLElement, Leaver>();
const closing = new WeakMap<HTMLElement, Animation>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** `el` leaves, with any others that leave now; `done` once it has. → stop waiting for it (it left the screen first). */
export function partPicture(el: HTMLElement, done: () => void): () => void {
  waiting.set(el, { el, done });
  timer ??= setTimeout(leaveTogether, GATHER_MS);
  return () => void waiting.delete(el);
}

const rowOf = (el: HTMLElement): HTMLElement | null => el.closest<HTMLElement>('[data-pictures]');
/** What's still in the row once `leaving` are out of it. */
const staying = (row: HTMLElement, leaving: ReadonlySet<Element>): HTMLElement[] =>
  [...row.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.tagName !== 'BR' && !leaving.has(c) && c.dataset.parting === undefined);

function leaveTogether(): void {
  timer = undefined;
  const all = [...waiting.values()].filter((l) => l.el.isConnected);
  waiting.clear();
  // From the top of the page down, whichever was found missing first.
  const inOrder = all.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  if (reducedMotion()) return inOrder.forEach((l) => l.done());
  const rows = new Map<HTMLElement | null, { leavers: Leaver[]; first: number; last: number }>();
  inOrder.forEach((l, i) => {
    const row = rowOf(l.el);
    const delay = Math.min(i, MAX_STEPS) * STEP_MS;
    const group = rows.get(row);
    rows.set(row, { leavers: [...(group?.leavers ?? []), l], first: group?.first ?? delay, last: delay });
    l.el.dataset.partAt = String(delay);
  });
  // Every row is measured before any moves.
  const starts: Array<() => Animation> = [];
  const ends: End[] = [];
  for (const [row, { leavers, first, last }] of rows) {
    if (!row) leavers.forEach((l) => l.done());
    else starts.push(closeRow(row, leavers, (first + last) / 2 + LEAD_MS, ends));
  }
  const moves = starts.map((start) => start());
  // Let go of together, in the frame the last one ends: where their margins meet is only right then.
  void Promise.allSettled(moves.map((m) => m.finished)).then(() => {
    for (const [i, row] of [...rows.keys()].filter((r) => r !== null).entries()) {
      // Another picture left it meanwhile: that close goes on.
      if (closing.get(row) !== moves[i]) continue;
      closing.delete(row);
      // An emptied row is hidden (images.module.css) as its last frame is let go.
      delete row.dataset.closing;
      moves[i]!.cancel();
    }
  });
}

interface Box {
  readonly height: number;
  readonly marginTop: string;
  readonly marginBottom: string;
}

const boxOf = (row: HTMLElement): Box => {
  const { marginTop, marginBottom } = getComputedStyle(row);
  return { height: row.getBoundingClientRect().height, marginTop, marginBottom };
};
/** An emptied row, and its last frame. */
interface End {
  readonly row: HTMLElement;
  readonly box: Box;
}
const FLAT: Box = { height: 0, marginTop: '0px', marginBottom: '0px' };

const keyframe = (b: Box): { height: string; marginTop: string; marginBottom: string } => ({ height: `${b.height}px`, marginTop: b.marginTop, marginBottom: b.marginBottom });

/** Lift the leavers out of the row and work out where the rest goes. → start the movement (the row closes after `wait` ms). */
function closeRow(row: HTMLElement, leavers: readonly Leaver[], wait: number, ends: End[]): () => Animation {
  const before = closing.get(row);
  const from = boxOf(row);
  const leaving = new Set<Element>(leavers.map((l) => l.el));
  const stay = staying(row, leaving);
  const was = stay.map((el) => el.getBoundingClientRect());
  const spots = leavers.map(({ el }) => ({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }));
  // The last close of this row (if it's still going) ends where this one starts.
  before?.cancel();
  row.dataset.closing = '';
  leavers.forEach(({ el }, i) => {
    const spot = spots[i]!;
    el.dataset.parting = '';
    Object.assign(el.style, { position: 'absolute', margin: '0', left: `${spot.left}px`, top: `${spot.top}px`, width: `${spot.width}px`, height: `${spot.height}px` });
  });
  const to = stay.length ? boxOf(row) : emptied(row, ends);
  const now = stay.map((el) => el.getBoundingClientRect());

  return () => {
    for (const { el, done } of leavers) {
      const fade = el.animate(
        [
          { opacity: 1, transform: 'none', filter: 'blur(0)' },
          { opacity: 0, transform: 'translateY(-4px) scale(0.965)', filter: 'blur(5px)' },
        ],
        { ...FADE, delay: Number(el.dataset.partAt) },
      );
      fade.onfinish = done;
    }
    // A row that was closing goes on at once: waiting again would stop it halfway.
    const close = { ...CLOSE, delay: before ? 0 : wait };
    stay.forEach((el, i) => {
      const [a, b] = [was[i]!, now[i]!];
      if (Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1) return;
      el.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: 'none' }], { ...close, fill: 'backwards' });
    });
    const move = row.animate([keyframe(from), keyframe(to)], close);
    closing.set(row, move);
    return move;
  };
}

/**
 * An emptied row's last frame: no height, and the bottom margin that puts what follows exactly where
 * it will be once the row is hidden (margins on both sides of it meet then, so 0 would be off),
 * with the rows emptied above it (`ends`) at their own last frames.
 */
function emptied(row: HTMLElement, ends: End[]): Box {
  const page = row.closest('[data-index]') ?? row.parentElement!;
  const height = (): number => page.getBoundingClientRect().height;
  const all = [...ends.map((e) => e.row), row];
  for (const r of all) r.style.display = 'none';
  const hidden = height();
  for (const r of all) r.style.display = '';
  for (const e of ends) Object.assign(e.row.style, keyframe(e.box));
  Object.assign(row.style, keyframe(FLAT));
  const box = { ...FLAT, marginBottom: `${hidden - height()}px` };
  for (const r of all) Object.assign(r.style, { height: '', marginTop: '', marginBottom: '' });
  ends.push({ row, box });
  return box;
}
