// A key chip in the chat box (`$NAME`, BLG-965) is drawn over the room its words take: its icon and
// padding are wider than the "$" they stand in for, so a short name ran past its room and over the
// space after it ("$RTL_API_KEY and" read as "RTL_API_KEYand"). Measured after each layout: a name
// that doesn't fit is drawn a little smaller (--fit), so the chip ends just before its room does.
//
// A chip is one solid block, but its words can still be on more than one line: typed ones that must
// stay as they are ("@add-auth" breaks after its "-"), a whole link or mention, a name wider than the
// box. A face over all of that is a sliver, so one drawn over hidden words goes on the line that has
// the most of them (data-placed, its name cut with an ellipsis), and one whose words are its name
// shows the words themselves on each line (data-split).
import { type RefObject, useLayoutEffect } from 'react';

/** The chips drawn over their words' room: a key's, and a schedule's time (its clock in front). */
const CHIPS = '[data-key-chip], [data-time-chip], [data-mention-chip]';
/** Room left between the chip and the next word. */
const GAP_PX = 2;
/** Never smaller than this (of the chip's own size): past it a hair of overlap reads better than tiny text. */
const MIN_FIT = 0.74;

/** Fit every chip in the layer to its room. */
function fitAll(layer: HTMLElement): void {
  for (const mark of layer.querySelectorAll<HTMLElement>('mark')) fitLines(mark);
  for (const chip of layer.querySelectorAll<HTMLElement>(CHIPS)) {
    const room = chip.parentElement?.firstElementChild;
    const name = chip.lastElementChild as HTMLElement | null;
    if (!room || !name || room === chip) continue;
    chip.style.removeProperty('--fit');
    const roomWidth = room.getBoundingClientRect().width;
    // Natural sizes: offsetWidth isn't touched by the grow-in animation's scale.
    const chipWidth = chip.offsetWidth;
    const nameWidth = name.scrollWidth;
    // A chip that starts before its room (a time's, into the box's padding) has that much more.
    const fits = roomWidth - Math.min(0, chip.offsetLeft) - GAP_PX;
    if (chipWidth <= fits || nameWidth <= 0) continue;
    const fit = Math.max(MIN_FIT, (fits - (chipWidth - nameWidth)) / nameWidth);
    chip.style.setProperty('--fit', fit.toFixed(3));
  }
}

/** A chip whose words are on more than one line: its face on one of them, or the words themselves. */
function fitLines(mark: HTMLElement): void {
  const room = mark.firstElementChild;
  const face = mark.lastElementChild as HTMLElement | null;
  if (!room || !face || face === room) return;
  const lines = [...room.getClientRects()].filter((r) => r.width > 0);
  const split = lines.length > 1;
  const placed = split && !face.matches(CHIPS);
  mark.toggleAttribute('data-split', split && !placed);
  if (face.hasAttribute('data-placed')) {
    face.removeAttribute('data-placed');
    face.removeAttribute('style');
  }
  if (!placed) return;
  const line = lines.reduce((a, b) => (b.width > a.width ? b : a));
  face.setAttribute('data-placed', '');
  // From wherever the browser puts the corner of words on two lines, to the line's.
  Object.assign(face.style, { inset: '0 auto auto 0', width: `${line.width}px`, height: `${line.height + 2}px` });
  const at = face.getBoundingClientRect();
  Object.assign(face.style, { left: `${line.left - at.left}px`, top: `${line.top - 1 - at.top}px` });
}

/** Keep the chips in `layer` inside their rooms; again once web fonts have loaded, and as the box gets wider or narrower. */
export function useKeyChipFit(layer: RefObject<HTMLElement | null>, pieces: unknown): void {
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el || !el.querySelector('mark')) return;
    fitAll(el);
    let live = true;
    let width = el.clientWidth;
    const resized = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitAll(el);
    });
    resized.observe(el);
    void document.fonts?.ready.then(() => live && layer.current && fitAll(layer.current));
    return () => {
      live = false;
      resized.disconnect();
    };
  }, [layer, pieces]);
}
