import { type RefObject, useLayoutEffect, useRef } from 'react';

/**
 * Short motion for lists and what you do in them, without a render per frame. Each move is added to
 * the ones still going (`composite: 'add'`), so a second key press goes on from where things are
 * instead of starting over, and nothing waits for an animation: the list has changed already.
 */

const OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const MOVE_MS = 200;
const ENTER_MS = 170;
const LEAVE_MS = 150;
/** The first rows come one right after the other. */
const STAGGER_MS = 16;
const STAGGERED = 9;
/** A jump through a long list glides only its last part. */
const GLIDE_PX = 140;

/** Nothing moves for who asked for that, in Beluga or in the system. */
const still = (): boolean => document.documentElement.dataset.motion === 'reduce' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function play(el: Element | null | undefined, frames: Keyframe[], duration: number, more: KeyframeAnimationOptions = {}): Animation | undefined {
  return el && !still() ? el.animate(frames, { duration, easing: OUT, ...more }) : undefined;
}

/** It is in its new place, and glides there from this far off. */
export const slideFrom = (el: Element | null | undefined, x: number, y: number, duration = MOVE_MS): void =>
  void (x || y ? play(el, [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }], duration, { composite: 'add' }) : undefined);

/** A key did what this button does: it gives, as under a click. */
export const press = (el: Element | null | undefined): void => void play(el, [{ transform: 'scale(1)' }, { transform: 'scale(0.94)', offset: 0.3 }, { transform: 'scale(1)' }], 180);

/** Other words in the same place: they come from the side you went to. Going through many, they just change. */
export function useTurn(box: RefObject<HTMLElement | null>, id: string | undefined, index: number): void {
  const was = useRef({ id, index, at: 0 });
  useLayoutEffect(() => {
    const { id: from, index: before, at } = was.current;
    const now = performance.now();
    was.current = { id, index, at: now };
    if (from === id || now - at < 110) return;
    const y = index === before ? 0 : index > before ? 10 : -10;
    play(box.current, [{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: 'none' }], ENTER_MS);
  }, [box, id, index]);
}

interface Place {
  readonly top: number;
  readonly height: number;
}

/**
 * The rows (`data-moves`) of a list after each change: those that moved glide to their place, new ones
 * come in, and one that grew unrolls. Only what's in sight.
 */
export function useRowsMotion(list: RefObject<HTMLElement | null>, rows: RefObject<HTMLElement | null>, ...changes: readonly unknown[]): void {
  const places = useRef<ReadonlyMap<string, Place> | undefined>(undefined);
  useLayoutEffect(() => {
    const view = list.current;
    const box = rows.current;
    if (!view || !box) return;
    const before = places.current;
    const from = view.scrollTop - 80;
    const to = view.scrollTop + view.clientHeight + 80;
    const all = [...box.querySelectorAll<HTMLElement>('[data-moves]')].map((el) => ({ el, id: el.dataset.moves!, top: el.offsetTop, height: el.offsetHeight }));
    places.current = new Map(all.map(({ id, top, height }) => [id, { top, height }]));
    if (still()) return;
    let nth = 0;
    for (const { el, id, top, height } of all) {
      const was = before?.get(id);
      const seen = top + height > from && top < to;
      if (!was) {
        if (!seen) continue;
        const delay = before ? 0 : Math.min(nth++, STAGGERED) * STAGGER_MS;
        play(el, [{ opacity: 0, transform: `translateY(${before ? 5 : 10}px)` }, { opacity: 1, transform: 'none' }], before ? ENTER_MS : 240, { delay, fill: 'backwards' });
        continue;
      }
      if (!seen && (was.top + was.height < from || was.top > to)) continue;
      slideFrom(el, 0, was.top - top);
      if (height > was.height) play(el, [{ clipPath: `inset(0 0 ${height - was.height}px 0)` }, { clipPath: 'inset(0)' }], MOVE_MS);
    }
  }, [list, rows, ...changes]);
}

/** Deleted: what it looked like slips out to the side while the others close up. Call it before it goes. */
export function slipOut(rows: HTMLElement | null, row: HTMLElement | null | undefined): void {
  if (!rows || !row || still()) return;
  const ghost = row.cloneNode(true) as HTMLElement;
  for (const el of [ghost, ...ghost.querySelectorAll('*')]) for (const name of ['id', 'data-row', 'data-moves', 'role']) el.removeAttribute(name);
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, { position: 'absolute', top: `${row.offsetTop}px`, left: `${row.offsetLeft}px`, width: `${row.offsetWidth}px`, pointerEvents: 'none' });
  rows.append(ghost);
  const gone = play(ghost, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-36px)' }], LEAVE_MS, { fill: 'forwards' });
  void gone?.finished.catch(() => undefined).then(() => ghost.remove());
}

/** The list scrolls there at once, and its rows glide the way. */
export function glideTo(list: HTMLElement | null, rows: HTMLElement | null, top: number): void {
  if (!list) return;
  const before = list.scrollTop;
  list.scrollTop = top;
  const by = list.scrollTop - before;
  slideFrom(rows, 0, Math.max(-GLIDE_PX, Math.min(GLIDE_PX, by)), 180);
}

/** As little as it takes to have the row in sight. Where it is in the list, whatever still moves. */
export function glideIntoView(list: HTMLElement | null, rows: HTMLElement | null, row: HTMLElement | null | undefined, room: number): void {
  if (!list || !rows || !row) return;
  const top = rows.offsetTop + row.offsetTop - room;
  const bottom = rows.offsetTop + row.offsetTop + row.offsetHeight + room;
  if (top < list.scrollTop || bottom - top > list.clientHeight) glideTo(list, rows, top);
  else if (bottom > list.scrollTop + list.clientHeight) glideTo(list, rows, bottom - list.clientHeight);
}

/** Words you picked fly to the field they go into. They're there already when this lands. */
export function flyTo(text: string, from: DOMRect | undefined, to: DOMRect | undefined, look: string | undefined): void {
  if (!from || !to || still()) return;
  const ghost = document.createElement('div');
  ghost.textContent = text.replace(/\s+/g, ' ').slice(0, 120);
  ghost.setAttribute('aria-hidden', 'true');
  ghost.translate = false;
  if (look) ghost.className = look;
  Object.assign(ghost.style, { position: 'fixed', zIndex: '60', left: `${from.left}px`, top: `${from.top}px`, maxWidth: `${Math.min(from.width, to.width)}px`, pointerEvents: 'none' });
  document.body.append(ghost);
  const x = to.left - from.left;
  const y = to.top - from.top;
  const flight = ghost.animate(
    [
      { transform: 'translate(0, 0)', opacity: 1 },
      { transform: `translate(${x * 0.9}px, ${y * 0.9}px) scale(0.97)`, opacity: 0.9, offset: 0.7 },
      { transform: `translate(${x}px, ${y}px) scale(0.94)`, opacity: 0 },
    ],
    { duration: 280, easing: 'cubic-bezier(0.5, 0, 0.2, 1)', fill: 'forwards' },
  );
  void flight.finished.catch(() => undefined).then(() => ghost.remove());
}
