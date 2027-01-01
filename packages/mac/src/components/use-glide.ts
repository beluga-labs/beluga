import { type RefObject, useLayoutEffect } from 'react';

/** One highlight that glides to the row you're on (`data-row` = `row`) instead of blinking from one to the next. None: it fades where it was. */
export function useGlide(list: RefObject<HTMLElement | null>, mark: RefObject<HTMLElement | null>, row: string | undefined, redraw: unknown): void {
  useLayoutEffect(() => {
    const el = mark.current;
    if (!el) return;
    const at = row === undefined ? undefined : list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"]`);
    if (!at) return void (el.style.opacity = '0');
    // It appears in its place, and glides only from a place it had.
    const shown = el.style.opacity === '1';
    if (!shown) el.style.transition = 'none';
    el.style.transform = `translateY(${at.offsetTop}px)`;
    el.style.height = `${at.offsetHeight}px`;
    if (!shown) {
      void el.offsetHeight;
      el.style.transition = '';
    }
    el.style.opacity = '1';
  }, [list, mark, row, redraw]);
}
