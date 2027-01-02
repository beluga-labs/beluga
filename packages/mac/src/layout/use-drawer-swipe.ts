import { tick } from '../lib/phone-app.js';
import { type RefObject, useEffect } from 'react';
import { drawerLands, isSideSwipe } from './drawer-swipe-model.js';

/**
 * The phone's drawer follows your finger (PhoneFrame.tsx): a swipe to the right anywhere on the page brings it in, one
 * to the left puts it away, and a quick flick is enough. What scrolls sideways itself (a row of filters, a wide table,
 * the terminal) keeps its swipes, and so does text you're selecting.
 */

const scrollsSideways = (from: EventTarget | null, root: Element): boolean => {
  for (let el = from instanceof Element ? from : null; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowX)) return true;
    if (el.matches('.xterm, input, textarea, [contenteditable="true"], input[type="range"], [data-keeps-swipes], .react-flow')) return true;
  }
  return false;
};

interface Drag {
  readonly x: number;
  readonly y: number;
  readonly at: number;
  /** Sideways for sure: the drawer moves with it. */
  moving: boolean;
}

export function useDrawerSwipe(frame: RefObject<HTMLElement | null>, drawer: RefObject<HTMLElement | null>, scrim: RefObject<HTMLElement | null>, open: boolean, enabled: boolean, setOpen: (open: boolean) => void): void {
  useEffect(() => {
    const root = frame.current;
    const el = drawer.current;
    const shade = scrim.current;
    if (!root || !el || !shade || !enabled) return;
    let drag: Drag | undefined;
    const width = (): number => el.offsetWidth || 1;
    /** How much of it shows (0 to 1) after moving this far. */
    const shown = (dx: number): number => Math.min(1, Math.max(0, (open ? 1 : 0) + dx / width()));
    const letGo = (): void => {
      for (const part of [el, shade]) {
        part.style.removeProperty('transition');
        part.style.removeProperty('transform');
        part.style.removeProperty('opacity');
      }
    };
    const start = (e: TouchEvent): void => {
      const t = e.touches[0];
      drag = t && e.touches.length === 1 && !scrollsSideways(e.target, root) ? { x: t.clientX, y: t.clientY, at: e.timeStamp, moving: false } : undefined;
    };
    const move = (e: TouchEvent): void => {
      const t = e.touches[0];
      if (!drag || !t) return;
      const dx = t.clientX - drag.x;
      if (!drag.moving) {
        const side = isSideSwipe(dx, t.clientY - drag.y);
        if (side === undefined) return;
        if (!side || dx > 0 === open || !(window.getSelection()?.isCollapsed ?? true)) return void (drag = undefined);
        drag.moving = true;
      }
      e.preventDefault();
      const part = shown(dx);
      el.style.transition = 'none';
      shade.style.transition = 'none';
      el.style.transform = `translateX(${(part - 1) * 100}%)`;
      shade.style.opacity = String(part);
    };
    const end = (e: TouchEvent): void => {
      const t = e.changedTouches[0];
      const was = drag;
      drag = undefined;
      if (!was?.moving) return;
      const dx = t ? t.clientX - was.x : 0;
      letGo();
      const lands = e.type === 'touchcancel' ? open : drawerLands({ open, dx, ms: e.timeStamp - was.at, width: width() });
      if (lands !== open) tick();
      setOpen(lands);
    };
    root.addEventListener('touchstart', start, { passive: true });
    root.addEventListener('touchmove', move, { passive: false });
    root.addEventListener('touchend', end);
    root.addEventListener('touchcancel', end);
    return () => {
      root.removeEventListener('touchstart', start);
      root.removeEventListener('touchmove', move);
      root.removeEventListener('touchend', end);
      root.removeEventListener('touchcancel', end);
      letGo();
    };
  }, [frame, drawer, scrim, open, enabled, setOpen]);
}
